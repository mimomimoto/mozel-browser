// Orca's bots as Mozel shows them: faces that tell bots apart, one word for a bot's leave, a room's reply mode and its
// turns kept by post, what a bot does now and the host's summary, a write to a bot's own soul in its words; and
// main/orca/bots.ts asking Orca for a face's colour and a room's reply mode.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PERMISSION_WORDS } from '../src/shared/agent.ts';
import { botFaces, botNow, botOfChat, botsSummary, botWriteOf, botWriteWords, freeHue, groupRoomOf, groupsOf, NO_BOTS, ORCA_BOT_ACCESS_WORDS, replyWords, TEAM_HEX, type BotChatLine, type OrcaBot, type OrcaBotChat } from '../src/shared/orca-bots.ts';
import { OrcaBots } from '../src/main/orca/bots.ts';

const bot = (id: string, name: string, more: Partial<OrcaBot> = {}): OrcaBot => ({
  id,
  name,
  folder: name.toLowerCase(),
  folderWorkspaceId: `w-${id}`,
  avatar: { kind: 'mascot', id: 'O1', letter: name[0]!, colour: '#b3dbf4' },
  colour: null,
  agent: 'claude',
  model: 'claude-haiku-5-5',
  access: 'ask',
  paused: false,
  homeSessionId: `home-${id}`,
  needsYou: 0,
  upNextNew: 0,
  lookAround: { on: false, every: 'every-4h', weekdaysOnly: true, focus: '' },
  tidyUp: { on: true, every: 'night' },
  itemsStale: 5,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  links: { slack: 0, linear: 0, github: false, google: false, askers: 0 },
  firstRun: false,
  createdAt: 1,
  sidebarOrder: null,
  chats: [],
  skillProjects: [],
  ...more,
});
const chat = (id: string, live: OrcaBotChat['live'], preview = ''): OrcaBotChat => ({ sessionId: id, threadId: `orca-${id}`, title: 'Home Chat', origin: 'home', live, preview, lastActiveAt: 1, closed: false, workers: [] });

test('faces: three bots named alike are told apart by the word that differs (Sc, Sr, C), each in a hue of its own', () => {
  const faces = botFaces([bot('a', 'Study Scout'), bot('b', 'Study Scribe'), bot('c', 'Study Critic')]);
  assert.deepEqual([...faces.values()], [
    { hue: 0, letters: 'Sc', colour: null },
    { hue: 1, letters: 'Sr', colour: null },
    { hue: 2, letters: 'C', colour: null },
  ]);
  // A hue Orca keeps for a bot (chosen on New bot) is its own; the others take the hues left, in order.
  const kept = botFaces([bot('a', 'Scout'), bot('b', 'Scribe', { colour: TEAM_HEX[0]!.night }), bot('c', 'Critic', { colour: TEAM_HEX[3]!.day })]);
  assert.deepEqual([...kept.values()].map((face) => face.hue), [1, 0, 3]);
  // A fifth bot goes round again; the next new bot is offered the hue fewest hold.
  assert.equal(freeHue([bot('a', 'A'), bot('b', 'B'), bot('c', 'C')]), 3);
  assert.equal(botFaces([bot('a', 'Solo')]).get('a')?.letters, 'S');
});

test('one word for a bot’s leave: the conversation field’s (Supervised), not “Ask first” beside it', () => {
  assert.equal(ORCA_BOT_ACCESS_WORDS.ask, 'Supervised');
  assert.equal(ORCA_BOT_ACCESS_WORDS.ask, PERMISSION_WORDS.supervised.name);
  assert.deepEqual(Object.values(ORCA_BOT_ACCESS_WORDS), ['Supervised', 'Auto-accept edits', 'Auto', 'Full access']);
});

test('a room: Orca’s reply mode with its bot, its members by session, and each post’s turns with their saved replies', () => {
  const [group] = groupsOf({ groups: [{ id: 'g', name: 'Review Room', revision: 2, members: [{ botId: 'a', sessionId: 's-a' }, { botId: 'b', sessionId: 's-b' }], replyMode: { kind: 'bot', botId: 'b' } }] });
  assert.equal(group!.replyMode, 'bot');
  assert.equal(group!.replyBot, 'b');
  assert.deepEqual(group!.members, [{ botId: 'a', sessionId: 's-a' }, { botId: 'b', sessionId: 's-b' }]);
  assert.equal(replyWords(group!, (id) => (id === 'b' ? 'Scribe' : null)), 'Scribe answers first');
  assert.equal(replyWords({ replyMode: 'all', replyBot: null }, () => null), 'Everyone answers');
  assert.equal(replyWords({ replyMode: 'mentions', replyBot: null }, () => null), 'Answers when named');
  const room = groupRoomOf({
    group: { id: 'g', name: 'Review Room', revision: 2, members: [], replyMode: { kind: 'all' } },
    messages: [
      { id: 'm1', sequence: 1, author: { kind: 'owner' }, text: 'first', createdAt: 1, turns: [{ botId: 'a', botName: 'Scout', sessionId: 's-a', reply: 'hi from Scout' }, { botId: 'b', botName: 'Scribe', sessionId: 's-b', reply: null }] },
      { id: 'm2', sequence: 2, author: { kind: 'owner' }, text: 'second', createdAt: 2, turns: [{ botId: 'a', botName: 'Scout', sessionId: 's-a' }, { botId: 'b', botName: 'Scribe', sessionId: 's-b', error: 'It stopped' }] },
    ],
  });
  assert.deepEqual(room.messages.map((one) => one.turns.map((turn) => [turn.name, turn.reply, turn.error])), [
    [['Scout', 'hi from Scout', ''], ['Scribe', null, '']],
    [['Scout', undefined, ''], ['Scribe', undefined, 'It stopped']],
  ]);
});

test('what a bot does now: a write to its soul asked in its words, chats that wait counted beside its items, the work it does with its time', () => {
  const soul: BotChatLine = { id: 'orca-home-a', status: 'waiting', doing: '', workingSince: null, ask: { kind: 'permission', title: 'Write: SOUL.md', detail: '', tool: 'edit', what: 'SOUL.md' } };
  const a = bot('a', 'Scout', { chats: [chat('home-a', 'needs-you')] });
  assert.deepEqual(botNow(a, [soul]), { state: 'asks', line: 'Asks: write down what it is for?', waits: 1 });
  // Orca's count of items stays 0 while a chat waits on an approval: the chat counts all the same.
  assert.deepEqual(botNow(bot('b', 'Scribe', { chats: [chat('home-b', 'needs-you')] }), []), { state: 'asks', line: 'Asks you', waits: 1 });
  assert.deepEqual(botNow(bot('c', 'Critic', { needsYou: 2, chats: [chat('home-c', 'needs-you')] }), []), { state: 'asks', line: 'Asks you', waits: 3 });
  const working: BotChatLine = { id: 'orca-home-d', status: 'working', doing: 'Writing hello.txt', workingSince: 1_000, ask: null };
  assert.deepEqual(botNow(bot('d', 'Planner', { chats: [chat('home-d', 'replying')] }), [working], 32_000), { state: 'working', line: 'Writing hello.txt · 31s', waits: 0 });
  assert.deepEqual(botNow(bot('e', 'Quiet', { chats: [chat('home-e', 'idle', 'Done.\nmore')] }), []), { state: 'idle', line: 'Done.', waits: 0 });
  const nows = new Map([
    ['a', botNow(a, [soul])],
    ['b', botNow(bot('b', 'Scribe', { chats: [chat('home-b', 'replying')] }), [])],
    ['c', botNow(bot('c', 'Critic', { chats: [chat('home-c', 'needs-you')] }), [])],
    ['e', botNow(bot('e', 'Quiet'), [])],
  ]);
  assert.deepEqual(botsSummary([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'e' }], nows), { working: ['a', 'b', 'c'], asking: ['a', 'c'], words: '3 at work · 2 ask' });
  assert.equal(botsSummary([{ id: 'e' }], nows).words, '');
});

test('a write a bot asks to its own soul or memory: which file and its words, out of the call’s JSON', () => {
  const write = botWriteOf({ title: 'SOUL.md', detail: JSON.stringify({ file_path: '/Users/x/.orca/bots/critic/SOUL.md', content: 'Critic gives clear, honest feedback on drafts.' }) });
  assert.deepEqual(write, { file: 'soul', text: 'Critic gives clear, honest feedback on drafts.', removed: '', added: '' });
  assert.equal(botWriteWords('Critic', write.file), 'Critic wants to write down what it is for');
  const edit = botWriteOf({ title: 'MEMORY.md', detail: JSON.stringify({ file_path: '/h/MEMORY.md', old_string: 'a', new_string: 'b' }) });
  assert.deepEqual(edit, { file: 'memory', text: '', removed: 'a', added: 'b' });
  assert.equal(botWriteWords('Critic', 'memory'), 'Critic wants to write down what it remembers');
  assert.equal(botWriteOf({ title: 'hello.txt', detail: JSON.stringify({ file_path: '/p/hello.txt', content: 'hi' }) }), null);
});

test('the bot a chat is of: its Home Chat, a chat of its, its turn in a room', () => {
  const a = bot('a', 'Scout', { chats: [{ ...chat('side-a', 'idle'), title: 'Release notes', origin: 'side' }] });
  const view = { ...NO_BOTS, on: true, bots: [a], groups: [{ id: 'g', name: 'Review Room', revision: 1, botIds: ['a'], replyMode: 'all', replyBot: null, threads: [], sessions: ['m-a'], members: [{ botId: 'a', sessionId: 'm-a' }] }] };
  assert.deepEqual([botOfChat(view, 'orca-home-a')?.chat, botOfChat(view, 'orca-side-a')?.chat, botOfChat(view, 'orca-m-a')?.chat, botOfChat(view, 'orca-x')], ['Home Chat', 'Release notes', 'Review Room', null]);
});

test('main asks Orca for the face’s colour on create, and for the room’s reply mode right after making it', async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const group = { id: 'g', name: 'Crew', hostId: 'local', revision: 1, members: [{ botId: 'a', sessionId: 's-a' }, { botId: 'b', sessionId: 's-b' }], replyMode: { kind: 'bot', botId: 'a' } };
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'bots.list': () => ({ bots: [{ id: 'a', name: 'Scout' }, { id: 'b', name: 'Scribe' }], botsEnabled: true }),
    'bots.upNext.unseen': () => ({ unseen: {} }),
    'bots.groups.list': () => ({ groups: [group] }),
    'bots.chatTree': () => ({ chats: [] }),
    'bots.create': () => ({ bot: { id: 'a', name: 'Scout' } }),
    'bots.update': () => ({}),
    'bots.groups.create': () => ({ group }),
    'bots.groups.update': (params) => {
      Object.assign(group, { replyMode: params['replyMode'], revision: 2 });
      return { group };
    },
  };
  const bots = new OrcaBots({
    call: (method, params) => {
      calls.push({ method, params: params as Record<string, unknown> });
      return Promise.resolve(answers[method]?.(params as Record<string, unknown>) ?? {});
    },
    connected: () => true,
    changed: () => undefined,
    pageChanged: () => undefined,
    worktrees: () => [],
  });
  await bots.create({ name: 'Scout', agent: 'claude', model: null, access: 'ask', colour: '#3d73b6' });
  assert.deepEqual(calls.find((one) => one.method === 'bots.create')?.params, { name: 'Scout', agent: 'claude', permissionMode: 'ask', avatarColor: '#3d73b6' });
  const made = await bots.createGroup('Crew', ['a', 'b'], { mode: 'all' });
  assert.deepEqual(calls.find((one) => one.method === 'bots.groups.update')?.params, { groupId: 'g', revision: 1, replyMode: { kind: 'all' } });
  assert.equal(made.replyMode, 'all');
  // One answers, the first member: Orca's own default, nothing to change.
  calls.length = 0;
  Object.assign(group, { replyMode: { kind: 'bot', botId: 'a' }, revision: 1 });
  await bots.createGroup('Crew', ['a', 'b'], { mode: 'bot', botId: 'a' });
  assert.equal(calls.some((one) => one.method === 'bots.groups.update'), false);
  // When named: Orca's `mentions`.
  await bots.createGroup('Crew', ['a', 'b'], { mode: 'mentions' });
  assert.deepEqual(calls.find((one) => one.method === 'bots.groups.update')?.params['replyMode'], { kind: 'mentions' });
  bots.stop();
});
