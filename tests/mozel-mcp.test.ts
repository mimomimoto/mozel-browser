// Mozel's MCP server as an agent meets it: the instructions, the guide and the state,
// the window tools with their schemas and annotations, which of them ask the user (the permission matrix), the guards
// against a flood of cards, the Activity's lines, and the hidden line with a conversation's first message.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Question } from '../src/shared/ask.ts';
import { McpRefusal, NOT_LET_IN } from '../src/shared/door.ts';
import { MOZEL_ABOUT, MOZEL_ABOUT_BEFORE, MOZEL_CONTEXT, shownWords, withMozelAbout } from '../src/shared/host-context.ts';
import type { AppStateSnapshot, Item, Space } from '../src/shared/ipc.ts';
import {
  askedEvaluate,
  changeQuestion,
  CODE_MAX,
  GUIDE_URI,
  GUIDE_VERSION,
  LIMITS,
  MOZEL_GUIDE,
  MOZEL_INSTRUCTIONS,
  mozelResources,
  mozelState,
  MozelGate,
  PRIVATE_WORDS,
  STATE_URI,
  tabsWords,
  TOOL_POLICY,
  WINDOW_TOOL_LIST,
  watchTurn,
  windowSet,
  type MozelOps,
  type MozelState,
} from '../src/shared/mozel-mcp.ts';
import { PAGE_CHAT_INSTRUCTIONS, PAGE_CHAT_INSTRUCTIONS_BEFORE } from '../src/shared/page-chat.ts';
import { BOARD_CHAT_INSTRUCTIONS } from '../src/shared/board-ai.ts';

const NAMES = ['state_read', 'tabs_list', 'page_read', 'palette_search', 'board_read', 'browser_open', 'browser_close', 'tab_open', 'tab_activate', 'split_set', 'sidebar_set', 'board_open', 'board_edit', 'project_open', 'tab_close', 'terminal_run'];
const READS = ['state_read', 'tabs_list', 'page_read', 'palette_search', 'board_read'];
const ASKS = ['tab_open', 'tab_activate', 'split_set', 'sidebar_set', 'board_open', 'board_edit', 'project_open'];
const ALWAYS = ['tab_close', 'terminal_run'];
/** Per site (browser_open), and on the conversation's own lent tab without asking (browser_close). */
const SITE = ['browser_open'];
const OWN = ['browser_close'];

// ----- a stand-in for main ---------------------------------------------------------------------------------------------

const EMPTY: MozelState = {
  mozel: { version: '0.0.0', guide: GUIDE_VERSION },
  you: null,
  window: { private: false, space: { id: 's1', name: 'Work' }, spaces: [], sidebars: { left: 'shown', right: 'shown' } },
  front: null,
  tabs: [],
  splits: [],
  projects: [],
};

interface Fake {
  ops: MozelOps;
  asked: Question[];
  did: string[];
  logged: Array<{ tool: string; what: string; ok: boolean; note: string }>;
  answers: Array<'once' | 'conversation' | 'no' | 'late'>;
  privateFront: boolean;
  lentCount: number;
}

/** Main as the window tools see it: three tabs in front (a page, a board, a conversation), one project; every act kept. */
function fake(): Fake {
  const f: Fake = { asked: [], did: [], logged: [], answers: [], privateFront: false, lentCount: 0, ops: undefined as unknown as MozelOps };
  const tabs: Record<string, { title: string; kind: 'web' | 'board' | 'conversation' | 'terminal' }> = { t1: { title: 'Atlas notes', kind: 'web' }, t2: { title: 'Plan', kind: 'board' }, t3: { title: 'Fix login', kind: 'conversation' }, t4: { title: 'zsh', kind: 'terminal' } };
  const did = (words: string): Promise<string> => {
    f.did.push(words);
    return Promise.resolve(`done: ${words}`);
  };
  f.ops = {
    state: () => ({ ...EMPTY, window: { ...EMPTY.window, private: f.privateFront } }),
    tab: (id) => tabs[id] ?? null,
    project: (words) => (words === 'mozel' || words === '/p/mozel' ? { name: 'mozel', folder: '/p/mozel' } : null),
    ownFolder: () => '/p/mozel/.wt/fix',
    pageText: (tab) => (tab === 'lent-1' ? Promise.resolve('Atlas\nThe launch is on Tuesday.') : Promise.reject(new Error('That tab is not lent to you: browser_tabs names the ones that are.'))),
    lent: (tab) => (tab === 'lent-1' ? { title: 'Atlas', url: 'http://127.0.0.1:4000/a' } : null),
    lentCount: () => f.lentCount,
    lentOpen: (url, beside, asked) => did(`lend ${url} ${beside} ${asked}`),
    lentClose: (tab) => did(`unlend ${tab}`),
    palette: (query) => `found ${query}`,
    boardRead: (board) => Promise.resolve(`board ${board}`),
    openTab: (url, background, beside) => did(`open ${url} ${background} ${beside}`),
    activate: (tab) => did(`activate ${tab}`),
    close: (tab) => did(`close ${tab}`),
    split: (ids, layout) => did(`split ${layout} ${ids.join(',')}`),
    sidebar: (side, shown) => did(`sidebar ${side} ${shown}`),
    boardOpen: (board) => did(`board-open ${board}`),
    boardEdit: (board, ops) => did(`board-edit ${board} ${ops}`),
    projectOpen: (folder, page) => did(`project ${folder} ${page}`),
    terminalRun: (command, folder) => did(`run ${command} @ ${folder}`),
    ask: (question) => {
      f.asked.push(question);
      return Promise.resolve(f.answers.shift() ?? 'once');
    },
    log: (entry) => f.logged.push(entry),
  };
  return f;
}

const CALLER = { threadId: 't3-thread-a', title: 'Fix login', host: 'T3 Code' };
/** A good call of every window tool. */
const GOOD: Record<string, Record<string, string>> = {
  state_read: {},
  tabs_list: {},
  page_read: { tab: 'lent-1' },
  palette_search: { query: 'atlas' },
  board_read: { board: 't2' },
  browser_open: { url: 'https://shop.example/lamp' },
  browser_close: { tab: 'lent-1' },
  tab_open: { url: 'https://example.com/docs?q=1' },
  tab_activate: { tab: 't1' },
  split_set: { tabs: JSON.stringify(['t1', 't2']), layout: 'columns' },
  sidebar_set: { side: 'right', shown: 'false' },
  board_open: {},
  board_edit: { board: 't2', ops: JSON.stringify([{ op: 'add', id: 'api', kind: 'box', text: 'API' }]) },
  project_open: { project: 'mozel', page: 'changes' },
  tab_close: { tab: 't1' },
  terminal_run: { command: 'npm test' },
};

// ----- the tools as listed --------------------------------------------------------------------------------------------

test('the window tools: named by intent, each with a title, a schema, annotations that say what it does', () => {
  assert.deepEqual(WINDOW_TOOL_LIST.map((tool) => tool.name), NAMES);
  for (const tool of WINDOW_TOOL_LIST) {
    assert.match(tool.name, /^[a-z]+_[a-z_]+$/, tool.name);
    assert.ok(tool.title && tool.title.length > 3, `${tool.name} has a title`);
    assert.ok(tool.description.length > 40, `${tool.name} says what it does`);
    const schema = tool.inputSchema;
    assert.equal(schema.type, 'object');
    assert.equal(schema.additionalProperties, false);
    for (const key of schema.required ?? []) assert.ok(key in schema.properties, `${tool.name}: required ${key} is a property`);
    for (const [key, property] of Object.entries(schema.properties)) {
      const type = (property as { type?: unknown }).type;
      assert.ok(['string', 'boolean', 'array', 'integer', 'number', 'object'].includes(type as string), `${tool.name}.${key} has a JSON type`);
      assert.ok(typeof (property as { description?: unknown }).description === 'string', `${tool.name}.${key} is described`);
    }
    // Annotations: hints, all four said.
    const a = tool.annotations!;
    assert.equal(typeof a.readOnlyHint, 'boolean');
    assert.equal(typeof a.idempotentHint, 'boolean');
    assert.equal(typeof a.openWorldHint, 'boolean');
    assert.equal(a.readOnlyHint, READS.includes(tool.name), `${tool.name}: read only iff it only looks`);
    if (!a.readOnlyHint) assert.equal(typeof a.destructiveHint, 'boolean');
  }
  // What cannot be undone says so; what reaches the open web says so.
  const destructive = WINDOW_TOOL_LIST.filter((tool) => tool.annotations?.destructiveHint === true).map((tool) => tool.name);
  assert.deepEqual(destructive, ['board_edit', 'tab_close', 'terminal_run']);
  const openWorld = WINDOW_TOOL_LIST.filter((tool) => tool.annotations?.openWorldHint === true).map((tool) => tool.name);
  assert.deepEqual(openWorld, ['page_read', 'browser_open', 'tab_open', 'terminal_run']);
  // Real JSON types where the value is no word, and enums where the choices are known.
  const props = (name: string): Record<string, Record<string, unknown>> => WINDOW_TOOL_LIST.find((tool) => tool.name === name)!.inputSchema.properties;
  assert.equal(props('tab_open')['background']!['type'], 'boolean');
  assert.equal(props('split_set')['tabs']!['type'], 'array');
  assert.deepEqual(props('split_set')['layout']!['enum'], ['columns', 'rows', 'triple', 'grid', 'single']);
  assert.deepEqual(props('sidebar_set')['side']!['enum'], ['left', 'right']);
  assert.deepEqual(props('project_open')['page']!['enum'], ['home', 'changes', 'setup', 'team', 'wiki', 'evals', 'board', 'settings']);
});

test('the permission matrix: reads answer at once, changes ask, closing and commands ask every time', () => {
  assert.deepEqual(Object.keys(TOOL_POLICY), NAMES);
  for (const name of NAMES) assert.equal(TOOL_POLICY[name], READS.includes(name) ? 'read' : ASKS.includes(name) ? 'ask' : SITE.includes(name) ? 'site' : OWN.includes(name) ? 'own' : 'always', name);
  assert.deepEqual(NAMES.filter((name) => TOOL_POLICY[name] === 'always'), ALWAYS);
});

test('every tool as the matrix says: a read never asks; a change asks first and acts only on a yes; each change is in the Activity', async () => {
  for (const name of NAMES) {
    const f = fake();
    const set = windowSet(CALLER, f.ops, new MozelGate(), 'x');
    const answer = await set.call(name, GOOD[name]!);
    assert.equal(typeof answer, 'string');
    const asks = !READS.includes(name) && !OWN.includes(name);
    assert.equal(f.asked.length, asks ? 1 : 0, `${name} asks ${asks ? 'once' : 'nothing'}`);
    assert.equal(f.did.length, READS.includes(name) ? 0 : 1, `${name} acts once`);
    assert.equal(f.logged.length, READS.includes(name) ? 0 : 1, `${name} is in the Activity once`);
    if (!READS.includes(name)) assert.deepEqual({ tool: f.logged[0]!.tool, ok: f.logged[0]!.ok, note: f.logged[0]!.note }, { tool: name, ok: true, note: OWN.includes(name) ? 'Its own lent tab' : 'Allowed' });
  }
  // A no: nothing is done, the agent is told so, and the Activity says it.
  for (const name of [...ASKS, ...ALWAYS, ...SITE]) {
    const f = fake();
    f.answers.push('no');
    await assert.rejects(windowSet(CALLER, f.ops, new MozelGate(), 'x').call(name, GOOD[name]!), /The user said no in Mozel: nothing was changed/);
    assert.deepEqual(f.did, []);
    assert.deepEqual(f.logged.map((one) => [one.ok, one.note]), [[false, 'Not allowed']]);
  }
  // No answer in time: the same, said as such.
  const late = fake();
  late.answers.push('late');
  await assert.rejects(windowSet(CALLER, late.ops, new MozelGate(), 'x').call('tab_open', GOOD['tab_open']!), /did not answer Mozel’s card in time/);
  assert.deepEqual(late.did, []);
});

test('Allow for This Conversation covers the arranging tools of that conversation only, never closing or a command', async () => {
  const f = fake();
  const gate = new MozelGate();
  const set = windowSet(CALLER, f.ops, gate, 'x');
  f.answers.push('conversation');
  await set.call('tab_open', GOOD['tab_open']!);
  for (const name of ASKS) await set.call(name, GOOD[name]!);
  assert.equal(f.asked.length, 1, 'asked once, then allowed for the conversation');
  assert.equal(f.logged.at(-1)!.note, 'Allowed for this conversation');
  // The card offered it, for an arranging tool.
  assert.deepEqual(f.asked[0]!.actions.map((action) => action.label), ['Don’t Allow', 'Allow for This Conversation', 'Open Tab']);
  // Closing and a command still ask, and their card does not offer it.
  for (const name of ALWAYS) await set.call(name, GOOD[name]!);
  assert.equal(f.asked.length, 3);
  assert.deepEqual(f.asked[1]!.actions.map((action) => action.label), ['Don’t Allow', 'Close Tab']);
  assert.equal(f.asked[1]!.actions[1]!.role, 'destroy');
  assert.deepEqual(f.asked[2]!.actions.map((action) => action.label), ['Don’t Allow', 'Run']);
  // Another conversation is asked.
  const other = windowSet({ ...CALLER, threadId: 'orca-b', host: 'Orca' }, f.ops, gate, 'x');
  await other.call('tab_activate', GOOD['tab_activate']!);
  assert.equal(f.asked.length, 4);
  // Turned off (or Mozel quit): every allowance goes.
  gate.clear();
  await set.call('tab_activate', GOOD['tab_activate']!);
  assert.equal(f.asked.length, 5);
});

test('the card: who asks, what in full, the keyboard on the way out', () => {
  const q = changeQuestion({ title: 'Fix login', host: 'Orca' }, 'terminal_run', '(in a new terminal, in /p)', '', 'npm test');
  assert.equal(q.kind, 'permission');
  assert.equal(q.icon, 'terminal');
  assert.deepEqual(q.title, ['Let ', { site: 'Fix login' }, ' run a command?']);
  assert.equal(q.code, 'npm test');
  assert.deepEqual(q.detail, ['(in a new terminal, in /p)']);
  assert.match(q.note!, /^Asked by its agent in Orca\. Mozel asks every time/);
  assert.equal(q.start, 'out');
  assert.equal(q.actions[0]!.role, 'out');
  assert.deepEqual(changeQuestion({ title: '', host: 'T3 Code' }, 'tab_open', 'x').title, ['Let ', { site: 'a conversation' }, ' open a tab?']);
});

test('what cannot be asked is refused in words before any card: bad addresses, unknown tabs, wrong counts, a private space', async () => {
  const f = fake();
  const set = windowSet(CALLER, f.ops, new MozelGate(), 'x');
  const refused: Array<[string, Record<string, string>, RegExp]> = [
    ['tab_open', { url: 'javascript:alert(1)' }, /http and https addresses only/],
    ['tab_open', { url: 'file:///etc/passwd' }, /http and https addresses only/],
    ['tab_open', { url: 'https://me:secret@example.com/' }, /name or a password/],
    ['tab_open', { url: 'example.com' }, /whole address/],
    ['tab_activate', { tab: 'nope' }, /No such tab in the space in front/],
    ['tab_close', { tab: 't3' }, /a conversation and a project’s page are the user’s to close/],
    ['split_set', { tabs: JSON.stringify(['t1']), layout: 'columns' }, /A columns layout takes 2 tabs; 1 were named/],
    ['split_set', { tabs: JSON.stringify(['t1', 't1']) }, /Each tab once/],
    ['split_set', { tabs: JSON.stringify(['t1', 'zz']) }, /No such tab/],
    ['split_set', { tabs: JSON.stringify(['t1', 't2']), layout: 'diagonal' }, /layout is one of/],
    ['sidebar_set', { side: 'top', shown: 'true' }, /side is left or right/],
    ['sidebar_set', { side: 'left', shown: 'maybe' }, /shown is true or false/],
    ['board_open', { board: 't1' }, /No board by that id/],
    ['board_edit', { board: 't2', ops: '{}' }, /a list of operations/],
    ['board_read', { board: 't1' }, /No board by that id/],
    ['project_open', { project: 'elsewhere' }, /No project by that folder or name/],
    ['project_open', { project: 'mozel', page: 'secrets' }, /A project’s page is one of/],
    ['terminal_run', { command: 'ls\nrm -i x' }, /one command of one line/],
    ['terminal_run', { command: 'ls', folder: '/etc' }, /not a project open in Mozel/],
    ['page_read', { tab: 't1' }, /That tab is not lent to you/],
  ];
  for (const [name, args, words] of refused) await assert.rejects(set.call(name, args), words, `${name} ${JSON.stringify(args)}`);
  assert.deepEqual(f.asked, []);
  assert.deepEqual(f.did, []);
  assert.deepEqual(f.logged, []);
  // A split without a layout takes the one its count has; one tab alone is "single".
  await set.call('split_set', { tabs: JSON.stringify(['t1', 't2', 't4']) });
  await set.call('split_set', { tabs: 't1' });
  assert.deepEqual(f.did, ['split triple t1,t2,t4', 'split single t1']);
  // terminal_run without a folder runs in the conversation's own; a project by its name runs in its folder.
  await set.call('terminal_run', { command: 'git status' });
  await set.call('terminal_run', { command: 'git status', folder: 'mozel' });
  assert.deepEqual(f.did.slice(2), ['run git status @ /p/mozel/.wt/fix', 'run git status @ /p/mozel']);
  // The window shows a private space: nothing is told or changed, but a lent page is still the agent's (to read, to close).
  f.privateFront = true;
  for (const name of NAMES.filter((one) => one !== 'page_read' && one !== 'browser_close')) await assert.rejects(set.call(name, GOOD[name]!), (error: Error) => error.message === PRIVATE_WORDS, name);
  const read = await set.call('page_read', { tab: 'lent-1' });
  assert.ok(typeof read === 'string' && read.includes('Tuesday'));
});

test('the guards: one card at a time, three refusals quiet a conversation for ten minutes, and the hour’s limits', async () => {
  let now = 1_000_000;
  const gate = new MozelGate(() => now);
  const f = fake();
  // One card at a time: a second change while the first waits is refused, unasked.
  let release: (answer: 'once') => void = () => undefined;
  f.ops.ask = (question) => {
    f.asked.push(question);
    return new Promise((resolve) => (release = resolve));
  };
  const set = windowSet(CALLER, f.ops, gate, 'x');
  const first = set.call('tab_open', GOOD['tab_open']!);
  await assert.rejects(set.call('tab_activate', GOOD['tab_activate']!), /still asking the user about your last change/);
  release('once');
  await first;
  assert.equal(f.asked.length, 1);
  // Three refusals within ten minutes: the fourth is not even asked, until the quiet has passed.
  const g = fake();
  g.answers.push('no', 'no', 'no');
  const quiet = windowSet(CALLER, g.ops, gate, 'x');
  for (let i = 0; i < 3; i += 1) await assert.rejects(quiet.call('tab_activate', GOOD['tab_activate']!), /said no/);
  await assert.rejects(quiet.call('tab_activate', GOOD['tab_activate']!), /said no 3 times in a few minutes/);
  assert.equal(g.asked.length, 3);
  now += LIMITS.quietMs + 1;
  await quiet.call('tab_activate', GOOD['tab_activate']!);
  assert.equal(g.asked.length, 4);
  // Reads: 300 an hour; the 301st is refused, and an hour later they may look again.
  const reads = windowSet({ ...CALLER, threadId: 'reader' }, fake().ops, gate, 'x');
  for (let i = 0; i < LIMITS.reads; i += 1) await reads.call('tabs_list', {});
  await assert.rejects(reads.call('tabs_list', {}), /300 looks an hour/);
  now += 60 * 60_000 + 1;
  await reads.call('tabs_list', {});
  // Commands: 20 an hour.
  const cmds = windowSet({ ...CALLER, threadId: 'runner' }, fake().ops, gate, 'x');
  for (let i = 0; i < LIMITS.commands; i += 1) await cmds.call('terminal_run', { command: `echo ${i}` });
  await assert.rejects(cmds.call('terminal_run', { command: 'echo again' }), /20 commands an hour/);
});

test('a caller Mozel does not know: every tool listed, each refused in words; the guide readable, the state not', async () => {
  const set = windowSet(null, null, new MozelGate(), 'Mozel knows no T3 Code thread for this call.');
  assert.deepEqual(set.tools.map((tool) => tool.name), NAMES);
  for (const name of NAMES) await assert.rejects(set.call(name, GOOD[name]!), /^Error: Mozel knows no T3 Code thread for this call\.$/);
  const resources = mozelResources(null, 'Not let in here.');
  assert.deepEqual(resources.list.map((one) => [one.uri, one.mimeType]), [[GUIDE_URI, 'text/markdown'], [STATE_URI, 'application/json']]);
  assert.equal(await resources.read(GUIDE_URI), MOZEL_GUIDE);
  await assert.rejects(resources.read(STATE_URI), (error: unknown) => error instanceof McpRefusal && error.code === NOT_LET_IN && error.message === 'Not let in here.');
  const known = mozelResources(() => EMPTY, 'x');
  assert.deepEqual(JSON.parse(await known.read(STATE_URI)), EMPTY);
});

// ----- what an agent is told ------------------------------------------------------------------------------------------

test('the instructions and the guide: what Mozel is, where to read more, how changes are asked; every tool in the guide', () => {
  for (const words of ['desktop web browser', GUIDE_URI, STATE_URI, 'state_read', 'ask the user in Mozel first', 'tab_close and terminal_run ask every time', 'lent', 'private space']) assert.ok(MOZEL_INSTRUCTIONS.includes(words), `instructions say ${words}`);
  assert.ok(MOZEL_INSTRUCTIONS.length < 2000, 'instructions are short');
  assert.ok(MOZEL_GUIDE.startsWith(`# Mozel: a guide for agents (version ${GUIDE_VERSION})`));
  for (const name of [...NAMES.filter((one) => !['state_read', 'tabs_list'].includes(one)), 'browser_tabs', 'browser_snapshot']) assert.ok(MOZEL_GUIDE.includes(`\`${name}\``), `the guide names ${name}`);
  for (const words of ['## The window', 'Spaces', 'splits', 'left sidebar', 'right sidebar', 'trays', 'palette', 'quick chat', 'Allow for This Conversation', 'history']) assert.ok(MOZEL_GUIDE.toLowerCase().includes(words.toLowerCase()), `the guide says ${words}`);
});

/** A space as the snapshot holds it. */
const space = (over: Partial<Space>): Space => ({ id: 's', name: 'S', glyph: null, icon: null, colour: null, private: false, itemIds: [], activeItemId: null, projectRoot: null, layout: null, splits: [], groups: [], groupOf: {}, lens: null, order: 'arranged', folds: [], ...over });
const web = (id: string, url: string, agent: { threadId: string; lent: boolean } | null = null): Item => ({ kind: 'web', id, url, title: `Page ${id}`, favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false, video: false, pip: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null, favoriteId: null, bookmarkId: null, agent });

test('mozel://state: the window in use as an agent may be told it, never a private space, an address without its query unless lent', () => {
  const items: Record<string, Item> = {
    w1: web('w1', 'https://bank.example/account?session=SECRET#top'),
    w2: web('w2', 'https://docs.example/a?x=1', { threadId: 't3-a', lent: true }),
    b1: { kind: 'board', id: 'b1', path: '/notes/Plan.board', title: 'Plan', pinned: true },
    c1: { kind: 'agent', id: 'c1', threadId: 't3-a', title: 'Fix login', pinned: false, presetId: 'p', cwd: '/p/mozel' },
    k1: { kind: 'terminal', id: 'k1', sessionId: 'x', title: 'zsh', pinned: false, presetId: 'shell', cwd: '/p/mozel', tmuxName: null },
    secret: web('secret', 'https://private.example/'),
  };
  const snapshot: Pick<AppStateSnapshot, 'spaces' | 'activeSpaceId' | 'items'> = {
    activeSpaceId: 's1',
    items,
    spaces: [
      space({ id: 's1', name: 'Work', itemIds: ['w1', 'w2', 'b1', 'c1', 'k1'], activeItemId: 'w1', splits: [{ id: 'sp1', name: 'Pair', root: { kind: 'leaf', value: 'w1' } as never, itemIds: ['w1', 'b1'], collapsed: false, pinned: false, favoriteId: null }], groups: [{ id: 'g1', name: 'mozel', collapsed: false, favoriteId: null, root: '/p/mozel' }, { id: 'g2', name: 'mozel tray', collapsed: false, favoriteId: null, root: null, tray: '/p/mozel' }], groupOf: { c1: 'g1', k1: 'g1', b1: 'g2' } }),
      space({ id: 's2', name: 'Hidden', private: true, itemIds: ['secret'] }),
    ],
  };
  const state = mozelState({ version: '1.2.3', snapshot, shell: { sidebar: 'hidden', projects: 'full' }, projects: [{ name: 'mozel', folder: '/p/mozel', host: 'T3 Code' }], caller: { threadId: 't3-a', title: 'Fix login', host: 'T3 Code', project: { name: 'mozel', folder: '/p/mozel' } } });
  assert.deepEqual(state.mozel, { version: '1.2.3', guide: GUIDE_VERSION });
  assert.deepEqual(state.you, { conversation: 't3-a', title: 'Fix login', host: 'T3 Code', project: { name: 'mozel', folder: '/p/mozel' }, tab: 'c1', lentTabs: ['w2'] });
  assert.deepEqual(state.window, { private: false, space: { id: 's1', name: 'Work' }, spaces: [{ id: 's1', name: 'Work', front: true, tabs: 5 }], sidebars: { left: 'hidden', right: 'shown' } });
  assert.deepEqual(state.front, { tab: 'w1', kind: 'web', title: 'Page w1' });
  assert.deepEqual(state.tabs.map((tab) => [tab.id, tab.kind, tab.address ?? tab.folder ?? tab.file ?? tab.conversation]), [
    ['w1', 'web', 'https://bank.example/account'],
    ['w2', 'web', 'https://docs.example/a?x=1'],
    ['b1', 'board', '/notes/Plan.board'],
    ['c1', 'conversation', 't3-a'],
    ['k1', 'terminal', '/p/mozel'],
  ]);
  assert.equal(state.tabs[1]!.lentToYou, true);
  assert.equal(state.tabs[0]!.lentToYou, undefined);
  assert.equal(state.tabs[2]!.pinned, true);
  assert.deepEqual(state.splits, [{ id: 'sp1', name: 'Pair', tabs: ['w1', 'b1'], shown: true }]);
  assert.deepEqual(state.projects, [{ name: 'mozel', folder: '/p/mozel', host: 'T3 Code', tabs: ['c1', 'k1'], tray: ['b1'] }]);
  const text = JSON.stringify(state);
  for (const never of ['SECRET', 'Hidden', 'private.example']) assert.ok(!text.includes(never), `the state never says ${never}`);
  assert.match(tabsWords(state), /^Space “Work”, 5 tabs:\n- w1 · web · Page w1 · https:\/\/bank\.example\/account \(in front\)/);
  assert.match(tabsWords(state), /Shown side by side: w1, b1\./);

  // The window shows the private space: nothing of it.
  const hidden = mozelState({ version: '1', snapshot: { ...snapshot, activeSpaceId: 's2' }, shell: { sidebar: 'full', projects: 'hidden' }, projects: [], caller: null });
  assert.equal(hidden.window.private, true);
  assert.equal(hidden.window.space, null);
  assert.deepEqual(hidden.tabs, []);
  assert.equal(hidden.front, null);
  assert.equal(tabsWords(hidden), PRIVATE_WORDS);
  assert.ok(!JSON.stringify(hidden).includes('private.example'));
});

// ----- the hidden line ------------------------------------------------------------------------------------------------

test('the first message carries Mozel’s line: a record after the words to T3 Code, a paragraph after them to Orca; the bubble shows the words', () => {
  const t3 = withMozelAbout('t3', 'Fix the login bug', { version: 1, records: [{ contextId: 'clip-1', kind: 'mozel-clip' }] });
  const records = (t3.context as { records: Array<{ kind: string; label?: string; payload?: { text: string } }> }).records;
  assert.deepEqual(records.map((record) => record.kind), ['mozel-clip', MOZEL_CONTEXT.about]);
  assert.equal(records[1]!.label, 'Mozel');
  assert.equal(records[1]!.payload!.text, MOZEL_ABOUT);
  assert.ok(t3.text.startsWith('Fix the login bug\n\n[Mozel](t3-context://v1/mozel-about/'), 'the words first: T3 names the thread from them');
  assert.equal(shownWords(t3.text), 'Fix the login bug');
  const orca = withMozelAbout('orca', 'Fix the login bug', null);
  assert.equal(orca.text, `Fix the login bug\n\n${MOZEL_ABOUT}`);
  assert.equal(orca.context, null);
  assert.equal(shownWords(orca.text), 'Fix the login bug');
  assert.equal(shownWords(withMozelAbout('orca', '', null).text), '');
  // The words of the user's that only quote it are theirs.
  assert.equal(shownWords(`${MOZEL_ABOUT} — what does this mean?`), `${MOZEL_ABOUT} — what does this mean?`);
  for (const words of ['mozel://guide', 'mozel://state', 'not the user’s words']) assert.ok(MOZEL_ABOUT.includes(words));
  // A page's and a board's conversation learn it from the instructions they get with their first message.
  for (const instructions of [PAGE_CHAT_INSTRUCTIONS, BOARD_CHAT_INSTRUCTIONS]) assert.match(instructions, /mozel:\/\/guide and mozel:\/\/state/);
  // To a host without structured context those stand before the words, and the bubble takes them off: new and old alike.
  for (const instructions of [PAGE_CHAT_INSTRUCTIONS, PAGE_CHAT_INSTRUCTIONS_BEFORE]) assert.equal(shownWords(`${instructions}\n\nAbout: Atlas (https://atlas.example/)\n\nWhat is new?`), 'What is new?');
  assert.equal(shownWords(`${BOARD_CHAT_INSTRUCTIONS}\n\nThe board “Plan”:\n\n### JSON\n\n\`\`\`json\n{}\n\`\`\`\n\nDraw it`), 'Draw it');
});

// ----- pages to work in ----------------------------------------------------------------------------------------------

test('a yes given once the window shows a private space changes nothing: what was asked would land there', async () => {
  for (const name of [...ASKS, ...ALWAYS, ...SITE]) {
    const f = fake();
    // The user went to a private space while the card waited, and says yes there.
    f.ops.ask = (question) => {
      f.asked.push(question);
      f.privateFront = true;
      return Promise.resolve('once');
    };
    await assert.rejects(windowSet(CALLER, f.ops, new MozelGate(), 'x').call(name, GOOD[name]!), { message: PRIVATE_WORDS }, name);
    assert.equal(f.asked.length, 1, name);
    assert.deepEqual(f.did, [], name);
  }
});

test('a card is taken back once the turn that asked has ended, not in a pause between two steps, nor while its host is away', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let run: boolean | null = true;
  let over = 0;
  const end = watchTurn(() => run, () => (over += 1));
  const looks = (times: number): void => {
    for (let i = 0; i < times; i += 1) t.mock.timers.tick(1_000);
  };
  looks(3);
  run = false;
  looks(1);
  run = true;
  looks(2);
  run = null;
  looks(30);
  assert.equal(over, 0);
  run = false;
  looks(2);
  assert.equal(over, 1);
  end();
  looks(5);
  assert.equal(over, 1);
  // A host that never said the turn runs says nothing with "not at work" either: the card stays.
  run = false;
  const unknown = watchTurn(() => run, () => (over += 1));
  looks(60);
  assert.equal(over, 1);
  unknown();
});

test('browser_open asks per site: the address in full; Allow for This Conversation covers that site only, never arranging the window', async () => {
  const f = fake();
  const gate = new MozelGate();
  const set = windowSet(CALLER, f.ops, gate, 'x');
  f.answers.push('conversation');
  assert.equal(await set.call('browser_open', { url: 'https://shop.example/lamp' }), 'done: lend https://shop.example/lamp true true');
  const card = f.asked[0]!;
  assert.deepEqual(card.title, ['Let ', { site: 'Fix login' }, ' open a page to work in?']);
  assert.deepEqual(card.detail, ['https://shop.example/lamp\n(a new tab beside the conversation, in a profile of its own, without your sign-ins)']);
  assert.equal(card.note, 'Asked by its agent in T3 Code, which can read and use the page. Allow for This Conversation lets it open more pages of shop.example without asking until Mozel quits.');
  assert.deepEqual(card.actions.map((action) => [action.label, action.role]), [['Don’t Allow', 'out'], ['Allow for This Conversation', 'other'], ['Open Page', 'go']]);
  assert.equal(card.start, 'out');
  // The same site again: no card, and the act is told it was not asked (the user's view is not changed unasked).
  assert.equal(await set.call('browser_open', { url: 'https://shop.example/rug', beside: 'false' }), 'done: lend https://shop.example/rug false false');
  assert.equal(f.asked.length, 1);
  // Another site asks; so does arranging the window: a site's allowance is no other.
  await set.call('browser_open', { url: 'https://other.example/' });
  await set.call('tab_activate', GOOD['tab_activate']!);
  assert.equal(f.asked.length, 3);
  // Another conversation is asked for the same site.
  await windowSet({ ...CALLER, threadId: 'orca-b', host: 'Orca' }, f.ops, gate, 'x').call('browser_open', { url: 'https://shop.example/lamp' });
  assert.equal(f.asked.length, 4);
  // Off (or Mozel quit): the allowance goes.
  gate.clear();
  await set.call('browser_open', { url: 'https://shop.example/lamp' });
  assert.equal(f.asked.length, 5);
  assert.deepEqual(f.logged.slice(0, 2).map((one) => [one.tool, one.what, one.note]), [['browser_open', 'shop.example', 'Allowed for this conversation'], ['browser_open', 'shop.example', 'Allowed for this conversation']]);
});

test('browser_open refuses in words before any card: no address, not http(s), a password in it, too many tabs lent; a private space in front', async () => {
  const f = fake();
  const set = windowSet(CALLER, f.ops, new MozelGate(), 'x');
  await assert.rejects(set.call('browser_open', { url: 'kiro.dev' }), /needs a whole address/);
  await assert.rejects(set.call('browser_open', { url: 'file:///etc/hosts' }), /http and https addresses only/);
  await assert.rejects(set.call('browser_open', { url: 'https://me:pw@example.com/' }), /name or a password/);
  f.lentCount = 6;
  await assert.rejects(set.call('browser_open', { url: 'https://example.com/' }), /^Error: 6 tabs are lent to this conversation already: close one you no longer need with browser_close/);
  f.lentCount = 0;
  f.privateFront = true;
  await assert.rejects(set.call('browser_open', { url: 'https://example.com/' }), new RegExp(PRIVATE_WORDS.slice(0, 40)));
  assert.deepEqual(f.asked, []);
  assert.deepEqual(f.did, []);
  // A no: nothing opened, said so.
  f.privateFront = false;
  f.answers.push('no');
  await assert.rejects(set.call('browser_open', { url: 'https://example.com/' }), /The user said no in Mozel/);
  assert.deepEqual(f.did, []);
});

test('browser_close closes a tab lent to the conversation without asking, never one of the user’s', async () => {
  const f = fake();
  const set = windowSet(CALLER, f.ops, new MozelGate(), 'x');
  assert.equal(await set.call('browser_close', { tab: 'lent-1' }), 'done: unlend lent-1');
  await assert.rejects(set.call('browser_close', { tab: 't1' }), /That tab is not lent to you/);
  assert.deepEqual(f.asked, []);
  // Even while the window shows a private space (a lent tab is the conversation's, wherever it stands).
  f.privateFront = true;
  assert.equal(await set.call('browser_close', { tab: 'lent-1' }), 'done: unlend lent-1');
  assert.deepEqual(f.logged.map((one) => [one.tool, one.ok, one.note]), [['browser_close', true, 'Its own lent tab'], ['browser_close', true, 'Its own lent tab']]);
});

test('browser_evaluate for a host’s agent: the code in full in Mozel’s card, asked every time; a no runs nothing; too long is refused unasked', async () => {
  const f = fake();
  const gate = new MozelGate();
  let ran = 0;
  const run = (): Promise<string> => {
    ran += 1;
    return Promise.resolve('It gave:\n"Atlas"');
  };
  assert.equal(await askedEvaluate(CALLER, f.ops, gate, 'lent-1', ' document.title ', run), 'It gave:\n"Atlas"');
  const card = f.asked[0]!;
  assert.deepEqual(card.title, ['Let ', { site: 'Fix login' }, ' run code in a page?']);
  assert.equal(card.code, 'document.title');
  assert.deepEqual(card.detail, ['(in the lent tab “Atlas”, 127.0.0.1:4000: a profile of the conversation’s own, without your sign-ins)']);
  assert.deepEqual(card.actions.map((action) => action.label), ['Don’t Allow', 'Run']);
  assert.match(card.note!, /Mozel asks every time for this\.$/);
  // Allowed for the conversation is no answer it offers; asked again the next time.
  await askedEvaluate(CALLER, f.ops, gate, 'lent-1', 'location.href', run);
  assert.equal(f.asked.length, 2);
  f.answers.push('no');
  await assert.rejects(askedEvaluate(CALLER, f.ops, gate, 'lent-1', 'document.cookie', run), /The user said no in Mozel: the code was not run/);
  assert.equal(ran, 2);
  await assert.rejects(askedEvaluate(CALLER, f.ops, gate, 't1', 'document.title', run), /That tab is not lent to you/);
  await assert.rejects(askedEvaluate(CALLER, f.ops, gate, 'lent-1', 'x'.repeat(CODE_MAX + 1), run), /4,000 characters at most here/);
  assert.equal(f.asked.length, 3);
  assert.deepEqual(f.logged.map((one) => [one.tool, one.what, one.ok, one.note]), [
    ['browser_evaluate', '127.0.0.1:4000', true, 'Allowed'],
    ['browser_evaluate', '127.0.0.1:4000', true, 'Allowed'],
    ['browser_evaluate', '127.0.0.1:4000', false, 'Not allowed'],
  ]);
});

test('what a card could not show as it runs is refused unasked: marks that turn the order round, letters that draw nothing, an address too long', async () => {
  const f = fake();
  const set = windowSet(CALLER, f.ops, new MozelGate(), 'x');
  const at = (code: number): string => String.fromCodePoint(code);
  // A right-to-left override, a zero-width space, the line separator (a line of its own to JavaScript), an escape, a Hangul filler.
  for (const code of [0x202e, 0x200b, 0x2028, 0x1b, 0x3164, 0xe0041]) {
    const words = new RegExp(`U\\+${code.toString(16).toUpperCase().padStart(4, '0')}`);
    await assert.rejects(set.call('terminal_run', { command: `echo a${at(code)}b` }), words);
    await assert.rejects(askedEvaluate(CALLER, f.ops, new MozelGate(), 'lent-1', `// reads only${at(code)}send()`, () => Promise.resolve('ran')), words);
  }
  await assert.rejects(set.call('tab_open', { url: `https://example.com/?${'a'.repeat(2_000)}` }), /2,000 characters at most/);
  await assert.rejects(set.call('browser_open', { url: `https://example.com/?${'a'.repeat(2_000)}` }), /2,000 characters at most/);
  assert.equal(f.asked.length, 0);
  // Words of other scripts and lines of code are asked as they are, a long one with a word on its length.
  await set.call('terminal_run', { command: 'echo こんにちは　世界 — déjà' });
  assert.equal(f.asked[0]!.code, 'echo こんにちは　世界 — déjà');
  const lines = Array.from({ length: 40 }, (_, i) => `step(${i});`).join('\n');
  await askedEvaluate(CALLER, f.ops, new MozelGate(), 'lent-1', lines, () => Promise.resolve('ran'));
  assert.equal(f.asked[1]!.code, lines);
  assert.match(f.asked[1]!.note!, /^40 lines: scroll to read all of it\. Asked by its agent/);
});

test('code allowed for the page the card names does not run in another site the tab went to meanwhile, nor in a tab taken back', async () => {
  let ran = 0;
  const run = (): Promise<string> => {
    ran += 1;
    return Promise.resolve('It gave:\n1');
  };
  const f = fake();
  type Page = { title: string; url: string } | null;
  let page: Page = { title: 'Atlas', url: 'https://atlas.example/a' };
  let then: Page = null;
  f.ops.lent = () => page;
  f.ops.ask = () => {
    page = then;
    return Promise.resolve('once');
  };
  const gate = new MozelGate();
  // Another page of the same site is what was allowed.
  then = { title: 'Atlas, next', url: 'https://atlas.example/b?c=1' };
  await askedEvaluate(CALLER, f.ops, gate, 'lent-1', '1', run);
  assert.equal(ran, 1);
  then = { title: 'Bank', url: 'https://bank.example/' };
  await assert.rejects(askedEvaluate(CALLER, f.ops, gate, 'lent-1', '1', run), /went to bank\.example while the user was asked about atlas\.example: the code was not run/);
  then = null;
  await assert.rejects(askedEvaluate(CALLER, f.ops, gate, 'lent-1', '1', run), /not lent to you any more: the code was not run/);
  assert.equal(ran, 1);
});

test('the instructions, the guide and the hidden line say that a URL is enough: browser_open, refs that last, answers that say what changed', () => {
  assert.equal(GUIDE_VERSION, 2);
  for (const words of ['browser_open', 'whole page', 'answer with what changed', 'Take Over']) assert.ok(MOZEL_INSTRUCTIONS.includes(words), `instructions say ${words}`);
  for (const words of ['`browser_open`', '`browser_close`', '`browser_hover`', 'within: <ref>', 'find: <words>', 'fields', 'Do not take a snapshot after each action', 'cookie wall']) assert.ok(MOZEL_GUIDE.includes(words), `the guide says ${words}`);
  assert.ok(MOZEL_ABOUT.includes('browser_open'));
  // A first message an older version sent to Orca still loses its old line in the bubble.
  assert.equal(shownWords(`Fix the login bug\n\n${MOZEL_ABOUT_BEFORE[0]}`), 'Fix the login bug');
  assert.equal(shownWords(MOZEL_ABOUT_BEFORE[0]!), '');
});
