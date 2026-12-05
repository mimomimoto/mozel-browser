// A bot's cards and the items only a bot's chat journals, read as Orca 1.4.284 journals them: the
// card becomes a line and a request of Mozel's own while it waits, and goes when the proposing bot's record says what was
// done with it; a sign-in page an agent asks for (`subject.url`) is a request that names its page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, reduceThread, type AgentEvent, type AgentThread } from '../src/shared/agent.ts';
import { cardOf, cardStateOf, createFromOfferFields, importAnswerWords, type OrcaCardBot, type OrcaImportOffer } from '../src/shared/orca-cards.ts';
import { OrcaThread } from '../src/shared/orca-thread.ts';

const offer = { botId: 'b1', offerId: 'o1', proposal: { name: 'Helper', purpose: 'Keeps notes.', watches: 'merges', worktrees: [{ id: 'w1', name: 'main' }] }, offeredAt: 1 };
const status = (itemId: string, body: Record<string, unknown>, sequence: number) => ({ itemId, revision: 0, sequence, observedAt: 1000 + sequence, body, turnScope: { kind: 'thread' } });
const page = (items: unknown[]) => ({ ok: true, page: { epoch: 'e', fence: 1, items, removedItemIds: [], submissions: [], window: { nextCursor: { epoch: 'e', sequence: 9 } } } });
const scout = (cards: Partial<OrcaCardBot['cards']> = {}): OrcaCardBot => ({ id: 'b1', name: 'Scout', agent: 'claude', cards: { acceptedOffers: [], offerAnswers: [], ...cards } });
const apply = (events: AgentEvent[], thread: AgentThread = newThread({ id: 'orca-x', presetId: 'orca', driver: 'claude', cwd: '/', title: 't', access: 'supervised' }, 1)): AgentThread => events.reduce((t, e) => reduceThread(t, e, 0), thread);

test('a new bot a bot proposes reads as Orca’s card, and Create Bot’s fields are Orca’s own card’s', () => {
  const card = cardOf({ kind: 'status', text: 'x', presentation: 'bot-create-offer', botCreateOffer: offer });
  assert.ok(card?.type === 'bot');
  assert.deepEqual(createFromOfferFields(card, { agent: 'claude', model: 'claude-haiku-5-5', access: 'ask' }, ' Helper 2 '), { name: 'Helper 2', agent: 'claude', launch: { model: 'claude-haiku-5-5' }, permissionMode: 'ask', handOff: [{ id: 'w1', name: 'main' }], seed: { purpose: 'Keeps notes.', watches: 'merges' }, fromOffer: { botId: 'b1', offerId: 'o1' } });
  assert.equal(cardOf({ kind: 'status', text: 'plain' }), null);
});

test('where a card stands: open, its name taken, made, made then deleted, answered, its bot gone, the bots not read', () => {
  const card = cardOf({ botCreateOffer: offer })!;
  assert.deepEqual(cardStateOf(card, 'i1', null), { kind: 'unknown' });
  assert.deepEqual(cardStateOf(card, 'i1', []), { kind: 'gone' });
  assert.deepEqual(cardStateOf(card, 'i1', [scout()]), { kind: 'open', nameTaken: false });
  assert.deepEqual(cardStateOf(card, 'i1', [scout(), { ...scout(), id: 'b2', name: 'helper' }]), { kind: 'open', nameTaken: true });
  assert.deepEqual(cardStateOf(card, 'i1', [scout({ acceptedOffers: [{ offerId: 'o1', botId: 'b9' }] }), { ...scout(), id: 'b9', name: 'Helper 2' }]), { kind: 'created', name: 'Helper 2' });
  assert.deepEqual(cardStateOf(card, 'i1', [scout({ acceptedOffers: [{ offerId: 'o1', botId: 'b9' }] })]), { kind: 'deleted' });
  assert.deepEqual(cardStateOf(card, 'i1', [scout({ offerAnswers: [{ cardId: 'i1', dismissed: true, sent: false }] })]), { kind: 'dismissed' });
});

test('an import’s answer in Orca’s words: all of it, or what is left out', () => {
  const card = cardOf({ botImportPlan: { botId: 'b1', app: 'Claw', name: 'c', items: [{ group: 'comes', what: 'A', why: '' }, { group: 'changed', what: 'B', why: '' }, { group: 'stays', what: 'C', why: '' }] } }) as OrcaImportOffer;
  assert.equal(importAnswerWords(card, new Set()), 'Import all of it.');
  assert.equal(importAnswerWords(card, new Set([1])), 'Import it, but leave out: B.');
});

test('a card is a line and, while open, a request under it that outlives its turn; the bots’ record takes it away', () => {
  let bots: OrcaCardBot[] | null = null;
  const orca = new OrcaThread({ bots: () => bots });
  const turn = (state: string) => status('t1', { kind: 'turn', turnId: 't1', state, startedAt: 1001 }, 1);
  const card = status('orca:bot-create-offer%3Ao1', { kind: 'status', text: 'Scout suggests a new bot, Helper: Keeps notes. Create it from New bot in Orca.', presentation: 'bot-create-offer', botCreateOffer: offer }, 2);
  // Before the bots are read: Orca's own words, no request.
  let thread = apply(orca.reset(page([turn('running'), card])));
  assert.equal(thread.requests.length, 0);
  assert.match(JSON.stringify(thread.entries), /Scout suggests a new bot, Helper/);
  bots = [scout()];
  thread = apply(orca.cardsChanged(), thread);
  assert.equal(thread.requests[0]?.kind, 'proposal');
  assert.equal(thread.requests[0]?.entry, thread.entries.find((entry) => entry.kind === 'notice')?.id);
  assert.match(JSON.stringify(thread.entries), /Scout proposes a new bot: Helper/);
  // The card does not hold the conversation, and the end of its turn leaves it standing.
  assert.notEqual(thread.status, 'waiting');
  thread = apply(orca.take(page([{ ...turn('completed'), revision: 1 }])).events, thread);
  assert.equal(thread.requests.length, 1);
  // Made from the card (in Orca or here): gone, and the line says so.
  bots = [scout({ acceptedOffers: [{ offerId: 'o1', botId: 'b9' }] }), { ...scout(), id: 'b9', name: 'Helper' }];
  thread = apply(orca.cardsChanged(), thread);
  assert.equal(thread.requests.length, 0);
  assert.match(JSON.stringify(thread.entries), /Scout proposed a new bot: Helper was created/);
});

test('the items only a bot’s chat journals are lines of their own', () => {
  const orca = new OrcaThread();
  const thread = apply(
    orca.reset(
      page([
        status('a', { kind: 'automation-saved', change: 'created', automation: { id: 'x', name: 'Daily digest' } }, 1),
        status('b', { kind: 'tool-added', botId: 'b1', tool: { name: 'linear', detail: 'https://mcp.linear.app', remote: true }, addedAt: 1 }, 2),
        status('c', { kind: 'automation-run-not-started', run: { runId: 'r', automation: { id: 'x', name: 'Daily digest' } }, error: 'paused', text: 'Daily digest did not start: the bot is paused.', at: 1 }, 3),
        status('d', { kind: 'bot-item-note', noteId: 'n', by: 'bot', entries: [{ uid: 'u', number: 4, title: 'Fix the build', status: 'in_progress', event: 'status' }] }, 4),
      ]),
    ),
  );
  assert.deepEqual(
    thread.entries.map((entry) => (entry.kind === 'notice' ? [entry.level, entry.text] : null)),
    [
      ['info', 'Saved the automation Daily digest'],
      ['info', 'Added the tool linear (https://mcp.linear.app)'],
      ['error', 'Daily digest did not start: the bot is paused.'],
      ['info', '#4 Fix the build: status (in progress)'],
    ],
  );
});

test('a sign-in page an agent asks the user to open is a request naming the page; Decline is a refusal', () => {
  const orca = new OrcaThread();
  const thread = apply(
    orca.reset(
      page([
        status('s', { kind: 'approval', title: 'Sign-in requested', description: 'Linear wants you to sign in', subject: { kind: 'url', url: 'https://linear.app/oauth?x=1' }, personOnly: true, detail: null, options: [{ id: 'open', label: 'Open sign-in page' }, { id: 'decline', label: 'Decline' }], resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null } }, 1),
        status('j', { kind: 'approval', title: 'Sign-in requested', subject: { kind: 'url', url: 'javascript:alert(1)' }, detail: null, options: [{ id: 'open', label: 'Open sign-in page' }], resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null } }, 2),
      ]),
    ),
  );
  const [first, second] = thread.requests;
  assert.equal(first?.kind === 'permission' ? first.page : null, 'https://linear.app/oauth?x=1');
  assert.deepEqual(first?.kind === 'permission' ? first.choices.map((choice) => choice.id) : [], ['allow', 'deny']);
  // An address that is not a web page is never offered as one.
  assert.equal(second?.kind === 'permission' ? (second.page ?? null) : 'no', null);
});
