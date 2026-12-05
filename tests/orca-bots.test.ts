// Orca's bots: the translator (shared/orca-bots.ts) on frames recorded against Orca 1.4.274
// (tests/fixtures/orca/bots/calls.jsonl: a bot made with Claude Haiku, its Home Chat's first-run turn, an item it set to
// Needs you with the quick replies Red and Blue, a fact added, a schedule made, changed and deleted, a group made and
// written to, and Orca's `botsChanged` notices), and main/orca/bots.ts against a stand-in of Orca's calls: what it asks Orca
// for each press, in Orca's own shapes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { activityOf, avatarOf, botChatOwners, botLine, botsOf, chatsOf, factsOf, groupRoomOf, groupsOf, itemEventsOf, itemsOf, memoryHistoryOf, ruleOf, ruleWords, tidyUpOf, triggerWords } from '../src/shared/orca-bots.ts';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import { OrcaBots } from '../src/main/orca/bots.ts';
import { OrcaLink } from '../src/main/orca/link.ts';
import { OrcaCredentialStore } from '../src/main/orca/credential.ts';
import { orcaThreadId } from '../src/shared/orca-wire.ts';
import { startFakeOrca } from '../e2e/fixtures/orca-fake.mjs';

type Row = { method?: string; params?: unknown; result?: unknown; notice?: Record<string, unknown> };
const rows: Row[] = readFileSync(path.join(import.meta.dirname, 'fixtures', 'orca', 'bots', 'calls.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Row);
const results = (method: string): unknown[] => rows.filter((row) => row.method === method).map((row) => row.result);
const last = (method: string): unknown => results(method).at(-1);
const BOT = '00000000-0000-4000-8000-0000000000b3';
const HOME = '3ca156fb-da76-47b0-9722-34172c527e75';

test('a bot of bots.list: its face, its agent and model, what it may do, Needs you counted beside the list, Look around as set', () => {
  const [bot] = botsOf(last('bots.list'), last('bots.upNext.unseen'));
  assert.ok(bot);
  assert.equal(bot.name, 'Mozel probe bot');
  assert.equal(bot.folder, 'mozel-probe-bot');
  assert.deepEqual(bot.avatar, { kind: 'mascot', id: 'O1', letter: 'M', colour: '#b3dbf4' });
  assert.equal(bot.agent, 'claude');
  assert.equal(bot.model, 'claude-haiku-5-5');
  assert.equal(bot.access, 'ask');
  assert.equal(bot.homeSessionId, HOME);
  assert.equal(bot.needsYou, 1);
  assert.equal(bot.upNextNew, 0);
  assert.deepEqual(bot.lookAround, { on: false, every: 'every-4h', weekdaysOnly: true, focus: '' });
  // Absent is on (Orca's defaults): tidy up each night, items stale after 5 days.
  assert.deepEqual(bot.tidyUp, { on: true, every: 'night' });
  assert.equal(bot.itemsStale, 5);
  assert.deepEqual(bot.links, { slack: 0, linear: 0, github: false, google: false, askers: 0 });
  // The list before the bot made its item: no Needs you, and a bot never read stays empty.
  assert.equal(botsOf(results('bots.list')[0]).length, 0);
  // A bot just made is in its first-run setup (Orca's `firstRun`), as the create's answer said.
  const made = botsOf({ bots: [(last('bots.create') as { bot: unknown }).bot] })[0]!;
  assert.equal(made.firstRun, true);
  assert.equal(made.homeSessionId, null);
});

test('faces: an emoji as it is, an uploaded picture and a mascot as a tile in the bot’s colour', () => {
  assert.deepEqual(avatarOf('🐙', 'Octo', null), { kind: 'emoji', text: '🐙' });
  assert.deepEqual(avatarOf('upload:abc', 'pic', '#3a3f4b'), { kind: 'picture', letter: 'P', colour: '#3a3f4b' });
  assert.deepEqual(avatarOf('mascot:K2', 'kit', 'not a colour'), { kind: 'mascot', id: 'K2', letter: 'K', colour: '#b3dbf4' });
});

test('its chats (bots.chatTree): the Home Chat with its last words; whose a chat is, by Mozel’s id of it', () => {
  const chats = chatsOf(last('bots.chatTree'));
  assert.deepEqual(chats, [{ sessionId: HOME, threadId: `orca-${HOME}`, title: 'Home Chat', origin: 'home', live: 'idle', preview: 'こんにちは！最初に何から始めましょうか？', lastActiveAt: 1795604088089, closed: false, workers: [] }]);
  const [bot] = botsOf(last('bots.list'));
  const group = groupsOf({ groups: [(last('bots.groups.create') as { group: unknown }).group] });
  const owners = botChatOwners({ on: true, enabled: true, bots: [{ ...bot!, chats }], groups: group });
  assert.equal(owners.get(`orca-${HOME}`), BOT);
  assert.equal(owners.get('orca-bot-group-member-5c31ddc6-b87a-478d-bc83-4098d22cfd0c'), 'group:b63ee475-397f-46ee-bdd6-a7305c5f6111');
  assert.equal(botLine({ ...bot!, chats }), 'Needs you · 1');
  assert.equal(botLine({ ...bot!, needsYou: 0, chats }), 'こんにちは！最初に何から始めましょうか？');
  assert.equal(botLine({ ...bot!, needsYou: 0, paused: true, chats }), 'Paused');
});

test('an item that needs you: its question by its event id, the quick replies, and its events in Orca’s words', () => {
  const { items, seenEventId } = itemsOf(last('bots.items.owner.list'));
  assert.equal(seenEventId, 'e0');
  assert.equal(items.length, 1);
  const item = items[0]!;
  assert.equal(item.status, 'needs_you');
  assert.equal(item.number, 1);
  assert.equal(item.title, 'Pick a colour for the test');
  assert.equal(item.doneMeans, 'The colour is chosen for the test');
  assert.equal(item.question?.eventId, 'e2');
  assert.equal(item.question?.gist, 'Test of the Needs you question.');
  assert.deepEqual(item.question?.decisions, [{ question: 'Which colour should the test use?', replies: [{ label: 'Red', detail: '', recommended: false }, { label: 'Blue', detail: '', recommended: false }], multi: false }]);
  assert.equal(item.othersLastEventId, 'e3');
  assert.deepEqual(item.chat, { sessionId: HOME, kind: 'home', title: 'Home' });
  const { events } = itemEventsOf(last('bots.items.owner.show'));
  assert.deepEqual(events.map((one) => [one.id, one.kind, one.by, one.text.split('\n')[0]]), [
    ['e1', 'made', 'bot', 'Made'],
    ['e2', 'commented', 'bot', 'Test of the Needs you question.'],
    ['e3', 'status', 'bot', 'Needs you'],
  ]);
  // The list before the item was made: nothing.
  assert.deepEqual(itemsOf(results('bots.items.owner.list')[0]).items, []);
});

test('activity: a schedule in words with its next run; an empty one; rules in words and made from Mozel’s choices', () => {
  const activity = activityOf(last('bots.activity'));
  assert.deepEqual(activity.schedules, [{ id: '85355f13-4a32-4eac-a494-2d61d60b8fc3', name: 'Probe weekday note', enabled: false, when: 'Weekdays at 09:00', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0', nextRunAt: 1795683600000, trigger: false, once: false, failing: false, lastRun: null }]);
  assert.equal(activity.upNext, null);
  assert.deepEqual(activityOf(results('bots.activity')[0]).schedules, []);
  assert.equal(ruleWords('FREQ=DAILY;BYHOUR=10;BYMINUTE=30'), 'Every day at 10:30');
  assert.equal(ruleWords('FREQ=WEEKLY;BYDAY=TU;BYHOUR=7;BYMINUTE=5'), 'Tuesdays at 07:05');
  assert.equal(ruleOf({ every: 'weekdays', hour: 9, minute: 0 }), 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0');
  assert.equal(ruleOf({ every: 'weekday', day: 'FR', hour: 17, minute: 45 }), 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=17;BYMINUTE=45');
  assert.equal(ruleOf({ every: 'day', hour: 10, minute: 30 }), 'FREQ=DAILY;BYHOUR=10;BYMINUTE=30');
  // The rule Mozel makes reads back as Orca saved it (the update's answer).
  assert.equal((last('automation.update') as { automation: { rrule: string } }).automation.rrule, ruleOf({ every: 'day', hour: 10, minute: 30 }));
  assert.equal(triggerWords([{ id: 't', source: 'github', event: 'pr_opened' }]), 'When GitHub has a pull request opened');
  // Up next as Orca's contract has it (no recorded look: Look around reads with the user's own GitHub tools).
  const up = activityOf({ activity: { automations: [], waits: [], workers: [], upNext: { state: { running: false, seenAt: 100, lastLookedAt: 90 }, items: [{ id: 's1', title: 'Old', why: '', ask: 'a', createdAt: 50 }, { id: 's2', title: 'New', why: 'Why', ask: 'b', createdAt: 150 }] } } }).upNext;
  assert.deepEqual(up?.suggestions.map((one) => [one.id, one.fresh]), [['s1', false], ['s2', true]]);
});

test('memory: MEMORY.md’s facts as Orca reads them (not its how-to line), the history row of an owner’s edit, tidy up', () => {
  const files = results('files.read') as Array<{ relativePath: string; content: string }>;
  const memory = files.filter((one) => one.relativePath === 'MEMORY.md');
  assert.deepEqual(factsOf(memory[0]!.content), []);
  assert.deepEqual(factsOf(memory.at(-1)!.content), [{ text: 'The test colour is chosen in Mozel', date: '2026-11-25', source: '' }]);
  assert.deepEqual(factsOf('# Memory\n- 2026-11-24 Likes tea · from: Home Chat\n```\n- not a fact\n```\nplain line'), [
    { text: 'Likes tea', date: '2026-11-24', source: 'Home Chat' },
    { text: 'plain line', date: '', source: '' },
  ]);
  assert.deepEqual(memoryHistoryOf(last('bots.memory.history')), [{ id: 'bb9ed650-1275-4706-b233-0adf195c6715', at: 1795604762776, by: 'You', says: 'Added “The test colour is chosen in Mozel”', undoable: true }]);
  assert.deepEqual(tidyUpOf(last('bots.tidyUp.get')), { on: true, every: 'night', running: false, last: null, error: '', turnedOff: '' });
  const tidied = tidyUpOf({ tidyUp: { setting: { on: true, every: 'week' }, running: false, last: { rowId: 'r1', at: 5, learned: ['a', 'b'], replaced: ['c'], filed: [{ topic: 't', count: 2 }], moved: 1, merged: 1, undone: false }, turnedOff: null, error: null } });
  assert.equal(tidied.last?.changes, 7);
  assert.equal(tidied.every, 'week');
});

test('a group: its members, Orca’s reply mode by its kind, each member’s own session, and the room’s words', () => {
  const [group] = groupsOf({ groups: [(last('bots.groups.create') as { group: unknown }).group] });
  assert.deepEqual(group, { id: 'b63ee475-397f-46ee-bdd6-a7305c5f6111', name: 'Probe group', revision: 1, botIds: [BOT], replyMode: 'bot', replyBot: BOT, threads: [], sessions: ['bot-group-member-5c31ddc6-b87a-478d-bc83-4098d22cfd0c'], members: [{ botId: BOT, sessionId: 'bot-group-member-5c31ddc6-b87a-478d-bc83-4098d22cfd0c' }] });
  const room = groupRoomOf(last('bots.groups.read'));
  assert.deepEqual(room.messages, [{ id: '5b8713cc-2588-47be-ba46-017f682b21a7', sequence: 1, by: { kind: 'owner' }, text: 'Reply with the single word hi', at: 1795604841198, turns: [{ botId: BOT, name: 'Mozel probe bot', sessionId: 'bot-group-member-5c31ddc6-b87a-478d-bc83-4098d22cfd0c', reply: undefined, error: '' }] }]);
});

// ----- main/orca/bots.ts against a stand-in of Orca's calls ------------------------------------------------------

function standIn(answers: Record<string, (params: Record<string, unknown>) => unknown> = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const views: unknown[] = [];
  const pages: Array<[string | null, string[]]> = [];
  const base: Record<string, (params: Record<string, unknown>) => unknown> = {
    'bots.list': () => last('bots.list'),
    'bots.upNext.unseen': () => ({ unseen: {} }),
    'bots.groups.list': () => ({ groups: [] }),
    'bots.chatTree': () => last('bots.chatTree'),
    'bots.create': () => last('bots.create'),
    'bots.update': () => ({}),
  };
  const bots = new OrcaBots({
    call: async (method, params) => {
      calls.push({ method, params: params as Record<string, unknown> });
      const answer = answers[method] ?? base[method];
      if (!answer) return {};
      return await answer(params as Record<string, unknown>);
    },
    connected: () => true,
    changed: (view) => views.push(view),
    pageChanged: (botId, kinds) => pages.push([botId, kinds]),
    worktrees: () => [{ id: 'wt-1', name: 'main', project: 'scratch' }],
  });
  return { bots, calls, views, pages };
}

test('the bots read whole on connecting; a burst of Orca’s notices reads once; an items notice’s counts are taken at once', async () => {
  const { bots, calls, views, pages } = standIn();
  bots.connectedNow();
  await bots.refresh();
  assert.equal(bots.view().bots.length, 1);
  assert.equal(bots.view().bots[0]!.chats[0]!.sessionId, HOME);
  assert.deepEqual([...bots.sessions()], [HOME]);
  const before = calls.filter((one) => one.method === 'bots.list').length;
  const notices = rows.filter((row) => row.notice).map((row) => row.notice!);
  const counted = notices.filter((one) => one['needsYou']);
  // The first items notice counted none (the item was Planned), the second one (it asked): each taken as it came.
  bots.notice(counted[0]!);
  assert.equal(bots.view().bots[0]!.needsYou, 0);
  bots.notice(counted[1]!);
  assert.equal(bots.view().bots[0]!.needsYou, 1);
  // An older count than the one taken is not taken.
  bots.notice(counted[0]!);
  assert.equal(bots.view().bots[0]!.needsYou, 1);
  for (const notice of notices) if (!notice['needsYou']) bots.notice(notice);
  await new Promise((resolve) => setTimeout(resolve, 300));
  while (!bots.idle()) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls.filter((one) => one.method === 'bots.list').length - before, 1);
  assert.deepEqual(pages.map(([id]) => id), [BOT, null]);
  assert.ok(views.length >= 2);
  bots.lost();
  assert.equal(bots.view().on, false);
  bots.stop();
});

test('what each press asks of Orca: a new bot with Look around off, an answer naming its question, a schedule, a hand-over and its way back', async () => {
  const { bots, calls } = standIn({
    'worktree.list': () => ({ worktrees: [{ id: 'wt-1', displayName: 'main', repo: 'scratch', agents: [{ agentType: 'claude' }] }] }),
    'bots.takeOver': () => {
      throw new Error('bot_not_found');
    },
  });
  await bots.refresh();
  const made = await bots.create({ name: 'Mozel probe bot', agent: 'claude', model: 'claude-haiku-5-5', access: 'ask' });
  assert.equal(made.id, BOT);
  assert.deepEqual(calls.find((one) => one.method === 'bots.create')?.params, { name: 'Mozel probe bot', agent: 'claude', launch: { model: 'claude-haiku-5-5' }, permissionMode: 'ask' });
  assert.deepEqual(calls.find((one) => one.method === 'bots.update')?.params, { botId: BOT, updates: { lookAround: { on: false } } });
  await bots.answer('00000000-0000-4000-8000-0000000000b2', 'Blue', 'e2');
  const comment = calls.find((one) => one.method === 'bots.items.owner.comment')!.params;
  assert.equal(comment['item'], '00000000-0000-4000-8000-0000000000b2');
  assert.equal(comment['text'], 'Blue');
  assert.equal(comment['questionId'], 'e2');
  assert.match(String(comment['requestId']), /^[0-9a-f-]{36}$/);
  await bots.addSchedule(BOT, { name: 'Note', prompt: 'Write the date', every: 'weekdays', hour: 9, minute: 0, runsIn: 'new' });
  const schedule = calls.find((one) => one.method === 'automation.create')!.params;
  assert.deepEqual({ ...schedule, creationKey: '-', dtstart: 0, timezone: '-' }, { creationKey: '-', name: 'Note', prompt: 'Write the date', agentId: 'claude', bot: { botId: BOT, runsIn: 'new', resultsTo: 'chat' }, workspaceMode: 'existing', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0', dtstart: 0, timezone: '-', timezoneExplicit: true, enabled: true });
  await assert.rejects(bots.handOver(BOT, 'wt-1', 'Tidy it'), /That bot is gone from Orca/);
  const moves = calls.filter((one) => one.method === 'worktree.set').map((one) => one.params);
  assert.deepEqual(moves, [{ worktree: 'id:wt-1', parentWorktree: 'id:folder:da90b23c-9456-4e31-bb74-acd539b4611a' }, { worktree: 'id:wt-1', noParent: true }]);
  await bots.remove(BOT, true);
  assert.deepEqual(calls.find((one) => one.method === 'bots.delete')?.params, { botId: BOT });
  await bots.remove(BOT, false);
  assert.deepEqual(calls.filter((one) => one.method === 'bots.delete').at(-1)?.params, { botId: BOT, deleteFolder: true });
  bots.stop();
});

// ----- the link and the stand-in: a bot's chat written to before Mozel follows it ---------------------------------

test('words sent to a chat at work that Mozel does not follow yet go as Orca’s queue-if-active, never as a plain send that interrupts it', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-orca-bots-'));
  const fake = await startFakeOrca({ dataDir: path.join(dir, 'orca'), delayMs: 40 });
  const sealer = { available: () => true, seal: (plain: string) => Buffer.from(plain).toString('base64'), open: (sealed: string) => Buffer.from(sealed, 'base64').toString('utf8') };
  const link = new OrcaLink({ dataDir: () => path.join(dir, 'orca'), credentials: new OrcaCredentialStore(path.join(dir, 'orca-link.json'), sealer), socket: (url) => new WebSocket(url), label: 'Mozel', version: '0.0.0', stateChanged: () => undefined, listChanged: () => undefined, event: () => undefined, retryMs: 100 });
  try {
    link.setEnabled(true);
    await link.pairWith(fake.accessLink());
    // A bot's turn at work in its Home Chat, which Mozel has not opened (no mirror of it).
    const botId = fake.bots.make('Scout');
    const home = fake.bots.homeOf(botId)!;
    // Its first-run turn ends first; then a long answer of the bot's runs (Orca's own window asked for it).
    for (let tries = 0; tries < 300 && (fake.sessionOf(home)?.turn || (fake.sessionOf(home)?.items ?? 0) < 3); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    void fake.typedInOrca(home, 'A long one', { kind: 'story' });
    const threadId = orcaThreadId(home);
    for (let tries = 0; tries < 300 && !link.line(threadId)?.activity; tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(link.line(threadId)?.activity, 'running');
    await link.send(threadId, { text: 'Asked from the bot’s page', steer: false });
    const sent = fake.commands.filter((one) => one.method === 'agentSession.send').at(-1)!.params as Record<string, unknown>;
    assert.equal(sent['delivery'], 'queue-if-active');
  } finally {
    link.shutdown();
    await fake.stop();
  }
});
