// A chat of Orca's (an agent session) as Mozel's conversation model (shared/agent.ts) sees it.
//
// Orca keeps a chat as a journal: items (`{itemId, revision, sequence, observedAt, body, turnScope}`), each told again
// whole at every revision, read in pages (`agentSession.history`: `tail` once, then `after` a cursor of `{epoch,
// sequence}`; a page that says `ok: false, reset` is a fresh tail, the journal having been rebuilt). Beside the items a
// page carries the messages that wait their turn (`queuedMessages`), the sends not yet taken up (`submissions`), the
// items that left (`removedItemIds`) and the session's `fence`, which every mutation names. This file keeps the items and
// turns each change into the events of Mozel's own model (`AgentEvent`), which main and the page apply with the one
// reducer. No I/O: the shapes were read from recorded traffic of Orca 1.4.271 (tests/fixtures/orca/) and its journal
// schemas (`agent-session-journal-schemas.ts`).

import { describeTool, diffOfTexts, oneLine, toolKindOf, withPastes, type AgentEvent, type AgentQuestion, type AgentRequest, type AgentTodo, type PermissionChoice, type QueuedMessage } from './agent.ts';
import { fitsMozelId, shortId } from './host-kit/ids.ts';
import type { OrcaCursor } from './orca-wire.ts';
import { shownWords } from './host-context.ts';
import { cardOf, cardStateOf, proposalOf, settledWords, type OrcaCard, type OrcaCardBot } from './orca-cards.ts';

/**
 * Orca's first words to a bot it just made (its `BOT_CREATED_KICKOFF`, shared/bot-created-kickoff.ts in Orca 1.4.274):
 * Orca's, not the user's. Orca tells it the same way (`startsWith` of the trimmed text).
 */
export const ORCA_BOT_KICKOFF = 'Orca: you were just created. Start your first-run setup.';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const strOr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const list = (value: unknown): Rec[] => (Array.isArray(value) ? value.map(rec) : []);

/** One item of the journal as Orca sends it. */
export interface OrcaItem {
  itemId: string;
  revision: number;
  sequence: number;
  sequenceIndex: number;
  observedAt: number;
  body: Rec;
  turnItemId: string | null;
}

/** A page of `agentSession.history` (its `result`, with or without `ok: false, reset`). */
export interface OrcaPage {
  reset: string | null;
  epoch: string | null;
  fence: number | null;
  items: OrcaItem[];
  removedItemIds: string[];
  /** The messages that wait; null where the page says nothing of them (a batch of the stream keeps the last list). */
  queued: Rec[] | null;
  submissions: Rec[];
  nextCursor: OrcaCursor | null;
  liveCursor: OrcaCursor | null;
  hasOlder: boolean;
  providerSession: { key: string; id: string } | null;
}

export function readPage(result: unknown): OrcaPage {
  const r = rec(result);
  const page = rec(r['page']);
  const cursorOf = (value: unknown): OrcaCursor | null => {
    const c = rec(value);
    return str(c['epoch']) !== '' && num(c['sequence']) !== null ? { epoch: str(c['epoch']), sequence: num(c['sequence'])! } : null;
  };
  const provider = rec(r['providerSession']);
  return {
    reset: r['ok'] === false ? str(r['reset']) || 'reset' : null,
    epoch: strOr(page['epoch']),
    fence: num(page['fence']) ?? num(r['fence']),
    items: list(page['items'])
      .map((item) => ({ itemId: str(item['itemId']), revision: num(item['revision']) ?? 0, sequence: num(item['sequence']) ?? 0, sequenceIndex: num(item['sequenceIndex']) ?? 0, observedAt: num(item['observedAt']) ?? 0, body: rec(item['body']), turnItemId: strOr(rec(item['turnScope'])['turnItemId']) }))
      .filter((item) => item.itemId !== ''),
    removedItemIds: Array.isArray(page['removedItemIds']) ? (page['removedItemIds'] as unknown[]).filter((one): one is string => typeof one === 'string') : [],
    queued: page['queuedMessages'] === undefined ? null : list(page['queuedMessages']),
    submissions: list(page['submissions']),
    nextCursor: cursorOf(rec(page['window'])['nextCursor']),
    liveCursor: cursorOf(page['liveCursor']),
    hasOlder: page['hasOlder'] === true,
    providerSession: str(provider['id']) !== '' ? { key: str(provider['key']), id: str(provider['id']) } : null,
  };
}

/** The words of a message's text blocks, one after the other. */
export function textOfBlocks(blocks: unknown): string {
  return list(blocks)
    .filter((block) => block['type'] === 'text')
    .map((block) => str(block['text']))
    .join('');
}

/** Orca's intent of a prompt's option, as Mozel's choice. */
const CHOICE_OF_INTENT: Record<string, PermissionChoice['id']> = { allow_once: 'allow', allow_always: 'allow-session', allow_session: 'allow-session', reject_once: 'deny', reject_always: 'deny', reject: 'deny', deny: 'deny' };
function choiceOf(option: Rec): PermissionChoice {
  const id = str(option['id']);
  const intent = str(option['intent']);
  const choice: PermissionChoice['id'] = CHOICE_OF_INTENT[intent] ?? (/deny|reject|cancel|decline/i.test(id) ? 'deny' : /session|always/i.test(id) ? 'allow-session' : 'allow');
  return { id: choice, label: str(option['label']) || id, option: id };
}

const ENDED_TURN: Record<string, 'completed' | 'interrupted' | 'failed'> = { completed: 'completed', interrupted: 'interrupted', cancelled: 'interrupted', canceled: 'interrupted', failed: 'failed', error: 'failed' };
const ENDED_TOOL = new Set(['completed', 'failed', 'denied', 'cancelled', 'canceled', 'interrupted', 'error']);
/** Claude Code's call that proposes a plan; its approval is Orca's "Review proposed plan". */
const PLAN_TOOLS = new Set(['ExitPlanMode', 'exit_plan_mode']);

interface Shown {
  kind: AgentRequest['kind'];
  requestId: string;
}

/** What the link gives a chat: the reader of a long paste Orca keeps as a file of its attachment store (main's, capped). */
export interface OrcaThreadOptions {
  /** The words of a paste file (a path `isOrcaAttachmentPath` holds), or null where it cannot be read. */
  readPaste?: (path: string) => string | null;
  /**
   * Orca's bots as far as their cards go (shared/orca-cards.ts), null until they were read: whether a card a bot left in
   * the chat (a new bot it proposes, …) still waits for the user, and the proposing bot's name.
   */
  bots?: () => ReadonlyArray<OrcaCardBot> | null;
}

/** A picture a chat names (a user's `image-ref`): a file of this machine, or an address; looked up by the name Mozel gave it. */
export interface OrcaPictureRef {
  path: string | null;
  url: string | null;
}

/**
 * One chat of Orca's, kept as its journal, giving the events of Mozel's model for each change. `reset` begins it with a
 * tail (and begins it again when Orca's journal was rebuilt); `take` follows each later page. Both return the events to
 * apply, in order; the caller applies them to a thread made with `newThread`.
 */
export class OrcaThread {
  private items = new Map<string, OrcaItem>();
  /** Which revision of each item Mozel was told. */
  private told = new Map<string, number>();
  private turnsStarted = new Set<string>();
  private turnsEnded = new Set<string>();
  /** The requests Mozel shows, by item: a permission, a question or a plan. */
  private shown = new Map<string, Shown>();
  /** Messages of the user's Orca holds and has begun no turn for (their submission pending or accepted): told when their turn begins. */
  private held = new Set<string>();
  private queueSig = '';
  /** Orca's queued messages as it last listed them, by the id Mozel's queue row carries: its message id and its body. */
  private queuedNow = new Map<string, { messageId: string; body: Rec }>();
  private submissionsSig = '';
  private contextSig = '';
  private modelTold: string | null = null;
  /** The epoch of the journal, its fence and the cursor the next `after` page is read from. */
  epoch: string | null = null;
  fence: number | null = null;
  cursor: OrcaCursor | null = null;
  providerSession: { key: string; id: string } | null = null;
  /** The last `observedAt` of a turn that ended: what "unread" is measured against. */
  lastEnded: number | null = null;
  private readonly readPaste: ((path: string) => string | null) | null;
  /** The pictures the user's messages name, by the short name Mozel's entry carries (what `image` is asked with). */
  private readonly pictures = new Map<string, OrcaPictureRef>();
  /** Paste files read, by path (read once: a replay tells the message again). */
  private readonly pastes = new Map<string, string | null>();
  /** Items told as a tool call; when each began, and how each ended (to tell its diff again with its own end). */
  private toolItems = new Set<string>();
  private toolStarted = new Map<string, number>();
  private toolEnded = new Map<string, { status: 'done' | 'failed' | 'denied'; at: number; exitCode: number | null }>();
  /** A diff item's patch, by the call it belongs to; and the call each diff item was given to. */
  private diffOf = new Map<string, string>();
  private diffCall = new Map<string, string>();
  /** What the last to-do list said (TodoWrite, Codex's update_plan), and the pictures each call was told with. */
  private todosSig = '';
  private picturesTold = new Map<string, string>();
  /** The notice of the provider's retries each retry row stands in (the run's first row's entry). */
  private retryRun = new Map<string, string>();
  /** The bots' cards in the chat, by item, with the words their line said last. */
  private cards = new Map<string, { card: OrcaCard; said: string; sig: string; at: number }>();
  private readonly bots: () => ReadonlyArray<OrcaCardBot> | null;

  constructor(options: OrcaThreadOptions = {}) {
    this.readPaste = options.readPaste ?? null;
    this.bots = options.bots ?? (() => null);
  }

  /**
   * The last answer of a turn Mozel shows, by Orca's id of its item: what a fork of Orca's goes through (`forkFrom`'s
   * `throughItemId`, "this response"). Null where the turn said nothing.
   */
  lastAnswerOf(turnId: string): string | null {
    const turn = [...this.items.values()].find((one) => one.body['kind'] === 'turn' && (str(one.body['turnId']) || entryId(one.itemId)) === turnId);
    if (!turn) return null;
    const answers = [...this.items.values()].filter((one) => one.turnItemId === turn.itemId && one.body['kind'] === 'message' && str(one.body['role']) === 'assistant').sort(bySequence);
    return answers.at(-1)?.itemId ?? null;
  }

  /**
   * A message of the user's no turn has claimed yet that waits for its turn: one whose send Orca holds (`pending`,
   * `accepted`), and one the page names no send of, the last thing journalled, less than TURN_WAIT_MS ago (the real Orca
   * 1.4.284 begins the turn seconds after the message; told at once, the message would stand in the turn before, or in
   * none). One
   * Orca refused, one something came after, or an older one, is told.
   */
  private waitsForTurn(item: OrcaItem, taken: ReadonlySet<string>, submissions: readonly Rec[] = []): boolean {
    const named = (messageId: string): boolean => messageId !== '' && item.itemId.endsWith(messageId);
    if ([...taken].some(named)) return true;
    if (submissions.some((one) => named(str(one['clientMessageId'])))) return false;
    // Anything journalled after it (an answer of a history taken in without turns) says it is not waiting.
    if ([...this.items.values()].some((one) => one.sequence > item.sequence)) return false;
    return Date.now() - item.observedAt < TURN_WAIT_MS;
  }

  /** A message that waits its turn in Orca, by the id of Mozel's queue row: Orca's message id and the body it holds. */
  queuedOf(id: string): { messageId: string; body: Rec } | null {
    return this.queuedNow.get(id) ?? null;
  }

  /** A picture a message of the user's named, by the name its entry carries; null for a name this chat never gave. */
  pictureOf(name: string): OrcaPictureRef | null {
    return this.pictures.get(name) ?? null;
  }

  /** A whole page read from the start (a tail, or the page of a reset): everything is forgotten and told again. */
  reset(result: unknown): AgentEvent[] {
    const page = readPage(result);
    this.items.clear();
    this.cursorFrom(page);
    for (const item of page.items) this.items.set(item.itemId, item);
    const pending = takenUp(page.submissions);
    return [...this.replay(pending, page.submissions), ...this.queueChanged(page.queued), ...this.submissionsChanged(page.submissions)];
  }

  /**
   * A page read after the cursor: each item at a revision Mozel has not had is told as it changed. A page of another epoch
   * (Orca says `reset`, or names a new one) begins the chat again: `reset` is true, and the caller builds the thread anew
   * from the events, forgetting what it held.
   */
  take(result: unknown): { reset: boolean; events: AgentEvent[] } {
    const page = readPage(result);
    if (page.reset !== null || (page.epoch !== null && this.epoch !== null && page.epoch !== this.epoch)) return { reset: true, events: this.reset(result) };
    this.cursorFrom(page);
    const out: AgentEvent[] = [];
    const fresh = page.items.filter((item) => (this.items.get(item.itemId)?.revision ?? -1) < item.revision || !this.items.has(item.itemId)).sort(bySequence);
    for (const item of fresh) this.items.set(item.itemId, item);
    // A turn names the user's message it answers: told right after the turn begins (as Mozel's own engine orders them),
    // so a message that comes a page before its turn, or in the same page before it, is not put into the turn before.
    const claimed = this.claimed();
    const pending = takenUp(page.submissions);
    for (const item of fresh) {
      if (item.body['kind'] === 'message' && str(item.body['role']) === 'user' && !this.told.has(item.itemId)) {
        if (claimed.has(item.itemId)) continue;
        // Sent, its turn not begun yet: told when its turn begins, or when Orca has taken it without a turn Mozel saw.
        if (this.waitsForTurn(item, pending, page.submissions)) {
          this.held.add(item.itemId);
          continue;
        }
      }
      out.push(...this.itemChanged(item));
    }
    for (const id of [...this.held]) {
      const item = this.items.get(id);
      if (!item || this.told.has(id) || claimed.has(id)) {
        this.held.delete(id);
        continue;
      }
      if (this.waitsForTurn(item, pending, page.submissions)) continue;
      this.held.delete(id);
      out.push(...this.itemChanged(item));
    }
    for (const id of page.removedItemIds) {
      const was = this.shown.get(id);
      if (was) {
        this.shown.delete(id);
        out.push({ type: 'request-gone', id: was.requestId });
      }
      this.items.delete(id);
      this.told.delete(id);
      this.cards.delete(id);
    }
    out.push(...this.queueChanged(page.queued), ...this.submissionsChanged(page.submissions));
    return { reset: false, events: out };
  }

  /**
   * One event of `agentSession.subscribe` (Orca's push: a `snapshot` or `reset` with a whole page, a `batch` with the
   * rows that changed, `end`), as a page: what `reset` and `take` take. A batch says nothing of the queue unless it
   * changed, so the page leaves `queuedMessages` out then.
   */
  stream(event: unknown): { reset: boolean; events: AgentEvent[]; ended: boolean } {
    const e = rec(event);
    const type = str(e['type']);
    if (type === 'end') return { reset: false, events: [], ended: true };
    if (type === 'snapshot' || type === 'reset') {
      const page = { ...rec(e['page']), ...(e['queuedMessages'] !== undefined ? { queuedMessages: e['queuedMessages'] } : {}) };
      const result = { ok: type === 'snapshot', ...(type === 'reset' ? { reset: str(e['reset']) || 'reset' } : {}), page, fence: e['fence'] };
      return { reset: true, events: this.reset(result), ended: false };
    }
    if (type !== 'batch') return { reset: false, events: [], ended: false };
    const batch = rec(e['batch']);
    const cursor = rec(batch['cursor']);
    const page: Rec = { epoch: cursor['epoch'], items: batch['items'], removedItemIds: batch['removedItemIds'], submissions: batch['submissions'], window: { nextCursor: cursor }, ...(e['fence'] !== undefined ? { fence: e['fence'] } : {}), ...(e['queuedMessages'] !== undefined ? { queuedMessages: e['queuedMessages'] ?? [] } : {}) };
    const taken = this.take({ ok: true, page });
    return { ...taken, ended: false };
  }

  private cursorFrom(page: OrcaPage): void {
    if (page.epoch !== null) this.epoch = page.epoch;
    if (page.fence !== null) this.fence = page.fence;
    const next = page.reset !== null ? (page.liveCursor ?? page.nextCursor) : (page.nextCursor ?? page.liveCursor);
    if (next) this.cursor = next;
    if (page.providerSession) this.providerSession = page.providerSession;
  }

  /** Everything kept, told from the start: what Mozel was told before is forgotten. */
  private replay(pending: ReadonlySet<string> = new Set(), submissions: readonly Rec[] = []): AgentEvent[] {
    this.told.clear();
    this.held.clear();
    this.turnsStarted.clear();
    this.turnsEnded.clear();
    this.shown.clear();
    this.queueSig = '';
    this.submissionsSig = '';
    this.contextSig = '';
    this.modelTold = null;
    this.lastEnded = null;
    this.toolItems = new Set();
    this.toolStarted = new Map();
    this.toolEnded = new Map();
    this.diffOf = new Map();
    this.diffCall = new Map();
    this.todosSig = '';
    this.picturesTold = new Map();
    this.retryRun = new Map();
    this.cards = new Map();
    const out: AgentEvent[] = [];
    // A turn names the user's message it answers: that message is told right after the turn begins, as Mozel's own
    // engine orders them, not where its own sequence put it (before the turn).
    const claimed = this.claimed();
    for (const item of [...this.items.values()].sort(bySequence)) {
      if (claimed.has(item.itemId) && !this.told.has(item.itemId)) continue;
      // Sent and not taken up yet (a chat read right after its first message, before Orca began its turn): told when
      // its turn begins, as `take` holds one. Told at once, it would stand in no turn: its bubble would not be drawn,
      // only the answer.
      if (item.body['kind'] === 'message' && str(item.body['role']) === 'user' && !claimed.has(item.itemId) && this.waitsForTurn(item, pending, submissions)) {
        this.held.add(item.itemId);
        continue;
      }
      out.push(...this.itemChanged(item));
    }
    // A message a turn claims whose turn never came (the journal cut short): told at the end.
    for (const id of claimed.keys()) {
      const item = this.items.get(id);
      if (item && !this.told.has(id)) out.push(...this.itemChanged(item));
    }
    return out;
  }

  /**
   * The user's messages each turn answers: the messages between the turn before and the turn, in the journal's order (a
   * turn's `userItemId` names the agent's own copy of the message, not the journal's item, so the order is what tells).
   * A message after the last turn is nobody's yet.
   */
  private claimed(): Map<string, string> {
    const claimed = new Map<string, string>();
    let waiting: string[] = [];
    for (const item of [...this.items.values()].sort(bySequence)) {
      if (item.body['kind'] === 'message' && str(item.body['role']) === 'user') waiting.push(item.itemId);
      else if (item.body['kind'] === 'turn') {
        for (const id of waiting) claimed.set(id, item.itemId);
        waiting = [];
      }
    }
    return claimed;
  }

  // ----- one item --------------------------------------------------------------------------------

  private itemChanged(item: OrcaItem): AgentEvent[] {
    const before = this.told.get(item.itemId);
    if (before !== undefined && before >= item.revision) return [];
    this.told.set(item.itemId, item.revision);
    const body = item.body;
    switch (str(body['kind'])) {
      case 'message':
        return this.messageChanged(item, before === undefined);
      case 'tool-call':
        return this.toolChanged(item);
      case 'diff':
        return this.diffChanged(item);
      case 'approval':
        return this.approvalChanged(item);
      case 'question':
        return this.questionChanged(item);
      case 'turn':
        return this.turnChanged(item);
      case 'status':
        return this.statusChanged(item, before === undefined);
      case 'agent-start':
        return before === undefined ? [{ type: 'notice', id: entryId(item.itemId), level: 'info', text: `Started an agent${str(body['agent']) ? ` (${str(body['agent'])})` : ''}: ${oneLine(str(body['task']), 200)}` }] : [];
      case 'agent-handoff':
        return before === undefined ? [{ type: 'notice', id: entryId(item.itemId), level: 'info', text: `Handed over: ${oneLine(str(body['task']), 200)}` }] : [];
      // What only a bot's chat journals (Orca's `BOT_JOURNAL_ITEM_BODIES`): one line each, as its own chat draws them.
      case 'automation-saved':
      case 'tool-added':
      case 'wait-ended':
      case 'automation-run-not-started':
      case 'bot-item-note': {
        const line = botLineOf(body);
        return line ? [{ type: 'notice', id: entryId(item.itemId), level: str(body['kind']) === 'automation-run-not-started' ? 'error' : 'info', text: line }] : [];
      }
      default:
        return [];
    }
  }

  private messageChanged(item: OrcaItem, first: boolean): AgentEvent[] {
    const body = item.body;
    const role = str(body['role']);
    const id = entryId(item.itemId);
    const text = textOfBlocks(body['blocks']);
    const out: AgentEvent[] = [];
    if (role === 'user') {
      // Whoever typed it (Orca's own window stamps `host`, a program `agent`), the words are the user's line: its pastes
      // as Mozel's paste chips, its skill and command as they were typed, its pictures by names `image` answers to.
      // Orca's own start of a bot it made is a line of the conversation, not a bubble of the user's.
      if (first && text.trim().startsWith(ORCA_BOT_KICKOFF)) out.push({ type: 'user', id, text: text.trim(), images: [], at: item.observedAt, origin: 'made' });
      else if (first) out.push({ type: 'user', id, text: shownWords(this.userWords(body)), images: this.userPictures(body['blocks']), at: item.observedAt });
      return out;
    }
    const done = str(body['state']) !== 'running' && str(body['state']) !== 'streaming';
    // Pictures the answer carries (`image-ref`: one the agent made or showed) are drawn under its words, as an answer's are.
    const pictures = list(body['blocks'])
      .filter((block) => block['type'] === 'image-ref')
      .map((block) => ({ src: str(block['path']) || str(block['url']), alt: str(block['alt']) }));
    if (role === 'assistant') out.push({ type: 'text', id, text: withPictures(text, pictures), append: false, done, parent: null });
    else if (role === 'reasoning' || role === 'thinking') out.push({ type: 'thinking', id, text, append: false, done, parent: null });
    else if (text !== '' && first) out.push({ type: 'notice', id, level: role === 'error' ? 'error' : 'info', text: oneLine(text, 400) });
    // Calls and their results written as blocks of the message (an agent that does not journal them as items of their own).
    let index = 0;
    let lastCall: { id: string; block: Rec } | null = null;
    for (const block of list(body['blocks'])) {
      index += 1;
      if (block['type'] === 'tool-call') {
        const callId = `${id}-c${index}`;
        const name = str(block['name']);
        const described = describeTool(name, block['input']);
        out.push({ type: 'tool', id: callId, name, tool: described.tool, title: described.title, detail: described.detail, path: described.path, parent: null, at: item.observedAt });
        out.push(...this.todosOf(name, block['input']));
        lastCall = { id: callId, block };
      } else if (block['type'] === 'tool-result' && lastCall) {
        const diff = diffOfInput(str(lastCall.block['name']), lastCall.block['input']);
        out.push({ type: 'tool-done', id: lastCall.id, status: block['isError'] === true ? 'failed' : 'done', output: str(block['output']), diff: diff === '' ? null : diff, exitCode: num(lastCall.block['exitCode']), at: item.observedAt });
        out.push(...this.picturesOf(lastCall.id, lastCall.block['outputImagePaths']));
        lastCall = null;
      }
    }
    return out;
  }

  private toolChanged(item: OrcaItem): AgentEvent[] {
    const body = item.body;
    const id = entryId(item.itemId);
    const name = str(body['name']);
    const described = describeTool(name, body['input']);
    const state = str(body['endedAs']) || str(body['state']);
    const ended = ENDED_TOOL.has(state);
    // When it began: as first seen, or (a call first seen ended, as in a tail) its end less the time Orca says it took.
    const took = num(body['durationMs']);
    let started = this.toolStarted.get(item.itemId);
    if (started === undefined) {
      started = ended && took !== null ? item.observedAt - took : item.observedAt;
      this.toolStarted.set(item.itemId, started);
    }
    this.toolItems.add(item.itemId);
    // Named at every revision (the reducer keeps the entry and takes a fuller input); its end once Orca says it ended.
    const out: AgentEvent[] = [{ type: 'tool', id, name, tool: described.tool, title: described.title, detail: described.detail, path: described.path, parent: null, at: started }];
    // A to-do list (Claude Code's TodoWrite, Codex's update_plan) is also the conversation's list, as for other hosts.
    out.push(...this.todosOf(name, body['input']));
    if (ended) {
      const output = rec(body['output']);
      const head = str(output['head']);
      const denied = state === 'denied' || /^user denied/i.test(head);
      const status = state === 'completed' ? 'done' : denied ? 'denied' : 'failed';
      const at = took !== null ? started + took : item.observedAt;
      const exitCode = num(body['exitCode']);
      this.toolEnded.set(item.itemId, { status, at, exitCode });
      // Its diff: the one Orca journals for it (a `diff` item), else one made from what an edit's input says.
      const diff = this.diffOf.get(item.itemId) || diffOfInput(name, body['input']);
      out.push({ type: 'tool-done', id, status, output: head === '' ? null : output['truncated'] === true ? `${head}\n… (${num(output['byteLength']) ?? 0} bytes in all)` : head, diff: diff === '' ? null : diff, exitCode, at });
    }
    out.push(...this.picturesOf(id, body['outputImagePaths']));
    return out;
  }

  /**
   * A diff Orca journals (`path`, `patch`; Codex rewrites an edit's call into one once its changes exist): the row of the
   * call it belongs to takes it, as other hosts' edits carry theirs. Its call is the same item (rewritten), else the edit
   * of its turn on its path; with none, it stands as an edit row of its own.
   */
  private diffChanged(item: OrcaItem): AgentEvent[] {
    const body = item.body;
    const patch = str(rec(body['patch'])['head']);
    const named = [str(body['path']), ...(Array.isArray(body['paths']) ? (body['paths'] as unknown[]).map(str) : [])];
    const paths = named.filter((one, index) => one !== '' && named.indexOf(one) === index);
    if (this.toolItems.has(item.itemId)) {
      this.diffOf.set(item.itemId, patch);
      const ended = this.toolEnded.get(item.itemId) ?? { status: 'done' as const, at: item.observedAt, exitCode: null };
      this.toolEnded.set(item.itemId, ended);
      return patch === '' ? [] : [{ type: 'tool-done', id: entryId(item.itemId), status: ended.status, output: null, diff: patch, exitCode: ended.exitCode, at: ended.at }];
    }
    const call = this.diffCall.get(item.itemId) ?? this.callForDiff(item, paths);
    if (call !== null) {
      this.diffCall.set(item.itemId, call);
      this.diffOf.set(call, patch);
      const ended = this.toolEnded.get(call);
      // A call still at work takes it when it ends (`toolChanged`).
      return ended && patch !== '' ? [{ type: 'tool-done', id: entryId(call), status: ended.status, output: null, diff: patch, exitCode: ended.exitCode, at: ended.at }] : [];
    }
    const id = entryId(item.itemId);
    const described = describeTool('Edit', { file_path: paths[0] ?? '' });
    const title = paths.length > 1 ? `${described.title} and ${paths.length - 1} more` : described.title;
    return [
      { type: 'tool', id, name: 'Edit', tool: 'edit', title, detail: paths.join('\n'), path: paths[0] ?? null, parent: null, at: item.observedAt },
      { type: 'tool-done', id, status: 'done', output: null, diff: patch === '' ? null : patch, exitCode: null, at: item.observedAt },
    ];
  }

  /** The edit call of a diff's turn on one of its paths, no other diff's yet: the latest before it, else the latest. */
  private callForDiff(item: OrcaItem, paths: string[]): string | null {
    const taken = new Set(this.diffCall.values());
    const same = (a: string, b: string): boolean => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
    const calls = [...this.items.values()]
      .filter((one) => one.body['kind'] === 'tool-call' && toolKindOf(str(one.body['name'])) === 'edit' && one.turnItemId === item.turnItemId && !taken.has(one.itemId))
      .filter((one) => {
        const path = describeTool(str(one.body['name']), one.body['input']).path;
        if (path) return paths.some((each) => same(each, path));
        // A patch call (Codex's apply_patch) names its files in its own text.
        const words = typeof one.body['input'] === 'string' ? one.body['input'] : JSON.stringify(one.body['input'] ?? '');
        return paths.some((each) => words.includes(each));
      })
      .sort(bySequence);
    const before = calls.filter((one) => bySequence(one, item) <= 0);
    return (before.at(-1) ?? calls.at(-1))?.itemId ?? null;
  }

  /** The conversation's to-do list from a call that writes one (Claude Code's TodoWrite, Codex's update_plan), when it changed. */
  private todosOf(name: string, input: unknown): AgentEvent[] {
    const args = rec(input);
    const n = name.toLowerCase();
    const todos: AgentTodo[] =
      n === 'todowrite'
        ? list(args['todos']).map((todo) => ({ text: str(todo['content']) || str(todo['subject']), status: todo['status'] === 'completed' ? 'done' : todo['status'] === 'in_progress' ? 'active' : 'pending' }))
        : n === 'update_plan'
          ? list(args['plan']).map((step) => ({ text: str(step['step']), status: step['status'] === 'completed' ? 'done' : step['status'] === 'in_progress' || step['status'] === 'inProgress' ? 'active' : 'pending' }))
          : [];
    const kept = todos.filter((todo) => todo.text !== '');
    if (kept.length === 0) return [];
    const sig = JSON.stringify(kept);
    if (sig === this.todosSig) return [];
    this.todosSig = sig;
    return [{ type: 'todos', todos: kept }];
  }

  /** The pictures a call viewed or made (`outputImagePaths`), drawn under it as an answer's pictures are, once per change. */
  private picturesOf(entry: string, paths: unknown): AgentEvent[] {
    const files = (Array.isArray(paths) ? (paths as unknown[]) : []).map(str).filter((one) => one !== '');
    const sig = files.join('\n');
    if (files.length === 0 || this.picturesTold.get(entry) === sig) return [];
    this.picturesTold.set(entry, sig);
    const text = withPictures('', files.map((src) => ({ src, alt: 'A picture it viewed' })));
    return text === '' ? [] : [{ type: 'text', id: `${entry}-p`, text, append: false, done: true, parent: null }];
  }

  /**
   * The user's words as Mozel shows them: a long paste Orca keeps as a file (`@<attachment store>/…/orca-paste-….txt`)
   * as a paste of the message (a chip, `pastesOf`), another file of the store by its name; the skill it named first as
   * `$name` (the skill chip), a command as `/name` before its words, as each was typed.
   */
  private userWords(body: Rec): string {
    const pictures = list(body['blocks']).filter((block) => block['type'] === 'image-ref').length;
    const { words, pastes } = this.attachmentsOf(withoutPictureMarks(textOfBlocks(body['blocks']), pictures));
    let text = words;
    const command = str(rec(body['command'])['name']).replace(/^\//, '');
    const envelope = commandEnvelope(text);
    if (envelope) text = `/${envelope.name.replace(/^\//, '')}${envelope.args ? ` ${envelope.args}` : ''}`;
    if (command !== '' && !startsWithToken(text, `/${command}`)) text = `/${command}${text ? ` ${text}` : ''}`;
    const skill = list(body['skills'])
      .map((one) => str(one['name']))
      .find((one) => /^[A-Za-z0-9][\w:.-]*$/.test(one));
    if (skill && command === '' && !startsWithToken(text, `$${skill}`)) {
      text = startsWithToken(text, `/${skill}`) ? `$${skill}${text.slice(skill.length + 1)}` : `$${skill}${text ? ` ${text}` : ''}`;
    }
    return withPastes(text, pastes);
  }

  private attachmentsOf(text: string): { words: string; pastes: string[] } {
    const pastes: string[] = [];
    let found = false;
    const words = text.replace(/@"(?:\\"|[^"])*"|@'[^']*'|@[^\s]+/g, (token) => {
      if (token.length > 8192) return token;
      const quoted = token[1] === '"' || token[1] === "'";
      const path = quoted ? (token[1] === '"' ? token.slice(2, -1).replace(/\\"/g, '"') : token.slice(2, -1)) : token.slice(1);
      if (!isOrcaAttachmentPath(path)) return token;
      found = true;
      const name = path.split(/[\\/]/).at(-1) ?? path;
      if (!/^orca-paste-.*\.txt$/.test(name)) return `[${name}]`;
      let body = this.pastes.get(path);
      if (body === undefined) {
        body = this.readPaste ? this.readPaste(path) : null;
        this.pastes.set(path, body);
      }
      if (body === null) return '[Pasted text]';
      pastes.push(body);
      return '';
    });
    return found ? { words: words.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/gm, '').replace(/^\s+|\s+$/g, ''), pastes } : { words: text, pastes };
  }

  /** The pictures of a message of the user's, each by a short name of its own (what `image` is asked with). */
  private userPictures(blocks: unknown): string[] {
    const names: string[] = [];
    for (const block of list(blocks)) {
      if (block['type'] !== 'image-ref') continue;
      const path = strOr(block['path']);
      const url = strOr(block['url']);
      if (!path && !url) continue;
      const name = shortId('p', path ?? url ?? '');
      this.pictures.set(name, { path, url: path ? null : url });
      names.push(name);
    }
    return names;
  }

  private approvalChanged(item: OrcaItem): AgentEvent[] {
    const body = item.body;
    const pending = str(rec(body['resolution'])['state']) === 'pending';
    const was = this.shown.get(item.itemId);
    if (!pending) {
      if (!was) return [];
      this.shown.delete(item.itemId);
      return [{ type: 'request-gone', id: was.requestId }];
    }
    if (was) return [];
    const requestId = shortId('q', item.itemId);
    const choices = list(body['options']).map(choiceOf);
    const plan = this.planFor(item);
    if (plan !== null) {
      this.shown.set(item.itemId, { kind: 'plan', requestId });
      return [{ type: 'request', request: { id: requestId, kind: 'plan', entry: null, plan, at: item.observedAt, choices } }];
    }
    // A sign-in page the agent asks the user to open (Orca's URL request, an MCP server's elicitation: `subject.url`).
    const subject = rec(body['subject']);
    const page = str(subject['kind']) === 'url' ? safePage(str(subject['url'])) : null;
    if (page) {
      this.shown.set(item.itemId, { kind: 'permission', requestId });
      const why = strOr(body['description']);
      return [{ type: 'request', request: { id: requestId, kind: 'permission', entry: null, tool: 'other', name: str(body['displayName']) || 'Sign-in', title: str(body['title']) || 'Sign-in requested', detail: page, diff: '', choices, at: item.observedAt, page, ...(why ? { reason: why } : {}) } }];
    }
    const toolName = str(body['toolName']);
    const title = str(body['description']) || str(body['title']);
    const detail = str(body['detail']);
    this.shown.set(item.itemId, { kind: 'permission', requestId });
    const reason = strOr(body['decisionReason']);
    return [{ type: 'request', request: { id: requestId, kind: 'permission', entry: null, tool: toolName ? toolKindOf(toolName) : 'other', name: str(body['displayName']) || toolName || 'Permission', title, detail, diff: '', choices, at: item.observedAt, ...(reason ? { reason } : {}) } }];
  }

  /** The plan an approval reviews: the words of the plan call of its turn, where Orca's approval has no tool of its own. */
  private planFor(item: OrcaItem): string | null {
    const body = item.body;
    // The plan the approval itself carries (Orca 1.4.284's `subject: { kind: 'plan', text }`), else the plan call's.
    const subject = rec(body['subject']);
    if (str(subject['kind']) === 'plan' && str(subject['text']).trim() !== '') return str(subject['text']);
    if (str(body['toolName']) !== '' && !PLAN_TOOLS.has(str(body['toolName']))) return null;
    if (!/plan/i.test(str(body['title'])) && !PLAN_TOOLS.has(str(body['toolName']))) return null;
    const calls = [...this.items.values()].filter((one) => one.body['kind'] === 'tool-call' && PLAN_TOOLS.has(str(one.body['name'])) && (item.turnItemId === null || one.turnItemId === item.turnItemId)).sort(bySequence);
    const call = calls.at(-1);
    const plan = call ? str(rec(call.body['input'])['plan']) : '';
    return plan !== '' ? plan : str(body['detail']) || str(body['description']) || str(body['title']);
  }

  private questionChanged(item: OrcaItem): AgentEvent[] {
    const body = item.body;
    const pending = str(rec(body['resolution'])['state']) === 'pending';
    const was = this.shown.get(item.itemId);
    if (!pending) {
      if (!was) return [];
      this.shown.delete(item.itemId);
      return [{ type: 'request-gone', id: was.requestId }];
    }
    if (was) return [];
    const requestId = shortId('q', item.itemId);
    this.shown.set(item.itemId, { kind: 'question', requestId });
    return [{ type: 'request', request: { id: requestId, kind: 'question', entry: null, questions: questionsOf(body), at: item.observedAt } }];
  }

  private turnChanged(item: OrcaItem): AgentEvent[] {
    const body = item.body;
    const turnId = str(body['turnId']) || entryId(item.itemId);
    const out: AgentEvent[] = [];
    const state = str(body['state']);
    if (!this.turnsStarted.has(turnId)) {
      // One turn at a time in Mozel: a turn still open when the next begins is ended as Orca last said it.
      for (const other of this.turnsStarted) if (!this.turnsEnded.has(other) && other !== turnId) out.push(...this.endTurn(other, { status: 'completed', at: item.observedAt }));
      this.turnsStarted.add(turnId);
      out.push({ type: 'turn-started', turn: turnId, at: num(body['startedAt']) ?? num(body['requestedAt']) ?? item.observedAt, before: null });
      for (const [messageId, turnItemId] of this.claimed()) {
        const message = turnItemId === item.itemId ? this.items.get(messageId) : undefined;
        if (message && !this.told.has(messageId)) {
          this.held.delete(messageId);
          out.push(...this.itemChanged(message));
        }
      }
    }
    const usage = rec(rec(body['contextUsage'])['used']);
    const used = num(usage['usedTokens']);
    const window = num(usage['windowTokens']) ?? num(rec(rec(body['contextUsage'])['window'])['tokens']);
    if (used !== null && window !== null) {
      const sig = `${used}/${window}`;
      if (sig !== this.contextSig) {
        this.contextSig = sig;
        out.push({ type: 'context', used, window });
      }
    }
    const model = strOr(usage['model']);
    if (model && model !== this.modelTold) {
      this.modelTold = model;
      out.push({ type: 'session', sessionRef: null, model });
    }
    const ended = ENDED_TURN[state];
    if (ended && !this.turnsEnded.has(turnId)) {
      const outcome = str(body['outcome']);
      const status = ended === 'completed' && (outcome === 'cancellation' || outcome === 'cancelled') ? 'interrupted' : ended === 'completed' && /fail|error/.test(outcome) ? 'failed' : ended;
      out.push(...this.endTurn(turnId, { status, at: num(body['completedAt']) ?? item.observedAt, error: status === 'failed' ? outcome || 'The turn failed' : null }));
    }
    return out;
  }

  private endTurn(turnId: string, end: { status: 'completed' | 'interrupted' | 'failed'; at: number; error?: string | null }): AgentEvent[] {
    this.turnsEnded.add(turnId);
    this.lastEnded = Math.max(this.lastEnded ?? 0, end.at);
    return [{ type: 'turn-ended', status: end.status, error: end.error ?? null, usage: null, cost: null, at: end.at }];
  }

  private statusChanged(item: OrcaItem, first: boolean): AgentEvent[] {
    const body = item.body;
    // A legacy turn row (`turnLifecycle`) stands for a turn item of its own; the turn items are what is followed.
    if (body['turnLifecycle']) return [];
    // A card a bot left for the user (a new bot it proposes, an import, an account): its line, and while it waits, the card.
    const card = cardOf(body);
    if (card) {
      if (first) this.cards.set(item.itemId, { card, said: '', sig: '', at: item.observedAt });
      return this.cardEvents(item.itemId, str(body['text']));
    }
    if (!first) return [];
    const failure = rec(body['failure']);
    const text = str(body['text']);
    if (text === '' && Object.keys(failure).length === 0) return [];
    // The provider retrying (not a failure yet): a run of such rows is one notice, its latest words (Orca's own
    // `collapseProviderRetryRuns`), told again under the run's first row's id, which the reducer changes in place.
    if (isRetry(body)) {
      const before = this.drawnBefore(item);
      const run = before && isRetry(before.body) ? (this.retryRun.get(before.itemId) ?? entryId(before.itemId)) : entryId(item.itemId);
      this.retryRun.set(item.itemId, run);
      return [{ type: 'notice', id: run, level: 'warn', text: oneLine(text || 'The provider hit a temporary problem and is retrying', 400) }];
    }
    const level = Object.keys(failure).length > 0 || str(body['tone']) === 'error' || str(body['tone']) === 'danger' ? 'error' : str(body['tone']) === 'warning' ? 'warn' : 'info';
    return [{ type: 'notice', id: entryId(item.itemId), level, text: oneLine(text || str(failure['message']) || 'Orca reported a failure', 400) }];
  }

  /** The item drawn right before this one (a turn's own records are timing only, and stand between nothing). */
  private drawnBefore(item: OrcaItem): OrcaItem | null {
    let before: OrcaItem | null = null;
    for (const one of [...this.items.values()].sort(bySequence)) {
      if (one.itemId === item.itemId) break;
      if (one.body['kind'] === 'turn' || (one.body['kind'] === 'status' && one.body['turnLifecycle'])) continue;
      before = one;
    }
    return before;
  }

  private queueChanged(queued: Rec[] | null): AgentEvent[] {
    if (queued === null) return [];
    this.queuedNow = new Map(queued.map((one) => [entryId(str(one['messageId']) || str(one['id'])), { messageId: str(one['messageId']) || str(one['id']), body: rec(one['body']) }]));
    // The words as the user's message shows them (a paste file as its chip), and its pictures by their names.
    const queue: QueuedMessage[] = queued.map((one) => ({ id: entryId(str(one['messageId']) || str(one['id'])), text: this.userWords(rec(one['body'])), images: this.userPictures(rec(one['body'])['blocks']) }));
    const sig = JSON.stringify(queue);
    if (sig === this.queueSig) return [];
    this.queueSig = sig;
    return [{ type: 'queue', queue }];
  }

  /** A send Orca has not taken up yet: the conversation works (its row says so) until the turn begins or Orca refuses it. */
  private submissionsChanged(submissions: Rec[]): AgentEvent[] {
    const pending = submissions.filter((one) => str(one['dispatchState']) === 'pending');
    const refused = submissions.filter((one) => /rejected|refused|failed/.test(str(one['dispatchState'])));
    const sig = JSON.stringify([pending.map((one) => str(one['clientMessageId'])), refused.map((one) => str(one['clientMessageId']))]);
    if (sig === this.submissionsSig) return [];
    // Refusals already told (by the last list's refused half: a message that was pending before is told when refused,
    // which a look into the whole last list would miss).
    const told = new Set(this.submissionsSig === '' ? [] : ((JSON.parse(this.submissionsSig) as string[][])[1] ?? []));
    this.submissionsSig = sig;
    const out: AgentEvent[] = [];
    if (pending.length > 0 && this.activeTurn() === null) out.push({ type: 'status', status: 'working', text: 'Sending' });
    let refusedNow = false;
    for (const one of refused) {
      const id = `s-${entryId(str(one['clientMessageId']))}`;
      if (told.has(str(one['clientMessageId']))) continue;
      refusedNow = true;
      out.push({ type: 'notice', id, level: 'error', text: `Orca did not take the message: ${str(one['reason']) || str(one['dispatchState'])}` });
    }
    // The "Sending" said for it ends with the refusal: nothing else sends and no turn runs, so the chat is at rest again
    // (else it would stand at work for ever).
    if (refusedNow && pending.length === 0 && this.activeTurn() === null) out.push({ type: 'status', status: 'idle' });
    return out;
  }

  // ----- what the link asks ------------------------------------------------------------------------

  /**
   * A bot's card as it stands now: its line (Orca's words while the bots are not read, then what became of it), and the
   * card itself while it waits for the user, standing under that line. Told again when the bots change (`cardsChanged`).
   */
  private cardEvents(itemId: string, orcaWords = ''): AgentEvent[] {
    const kept = this.cards.get(itemId);
    if (!kept) return [];
    const bots = this.bots();
    const state = cardStateOf(kept.card, itemId, bots);
    const proposer = bots?.find((bot) => bot.id === kept.card.botId)?.name ?? 'The bot';
    const text = state.kind === 'unknown' ? oneLine(orcaWords || settledWords(kept.card, proposer, state), 400) : settledWords(kept.card, proposer, state);
    const out: AgentEvent[] = [];
    const id = entryId(itemId);
    if (text !== kept.said) {
      kept.said = text;
      out.push({ type: 'notice', id, level: 'info', text });
    }
    const requestId = shortId('c', itemId);
    const was = this.shown.get(itemId);
    const proposal = state.kind === 'open' ? proposalOf(kept.card, proposer, state) : null;
    const sig = proposal ? JSON.stringify(proposal) : '';
    if (sig === kept.sig && (proposal === null) === (was === undefined)) return out;
    kept.sig = sig;
    if (was) {
      this.shown.delete(itemId);
      out.push({ type: 'request-gone', id: was.requestId });
    }
    if (proposal) {
      this.shown.set(itemId, { kind: 'proposal', requestId });
      out.push({ type: 'request', request: { id: requestId, kind: 'proposal', entry: id, proposal, at: kept.at } });
    }
    return out;
  }

  /** The bots changed (one was made, a card answered on another device): each card's line and card as they stand now. */
  cardsChanged(): AgentEvent[] {
    return [...this.cards.keys()].flatMap((itemId) => this.cardEvents(itemId));
  }

  /** The card a request of Mozel's stands for, with its item's id (what Orca's answers name it by). */
  cardOf(requestId: string): { itemId: string; card: OrcaCard } | null {
    for (const [itemId, shown] of this.shown) {
      if (shown.requestId !== requestId || shown.kind !== 'proposal') continue;
      const kept = this.cards.get(itemId);
      return kept ? { itemId, card: kept.card } : null;
    }
    return null;
  }

  /** The turn at work (Orca's `turnId`), or null. */
  activeTurn(): string | null {
    for (const turnId of this.turnsStarted) if (!this.turnsEnded.has(turnId)) return turnId;
    return null;
  }

  /** The item a request of Mozel's stands for, with the revision an answer must name; null when it is no longer open. */
  requestOf(requestId: string): { itemId: string; revision: number; kind: AgentRequest['kind']; body: Rec } | null {
    for (const [itemId, shown] of this.shown) {
      if (shown.requestId !== requestId) continue;
      const item = this.items.get(itemId);
      if (!item) return null;
      return { itemId, revision: item.revision, kind: shown.kind, body: item.body };
    }
    return null;
  }

  /** The id of a question's option by its label, as Orca's answer names it; words of the user's own otherwise. */
  answerOf(requestId: string, questionId: string, labels: readonly string[]): { questionId: string; optionIds: string[]; other?: string } {
    const found = this.requestOf(requestId);
    const questions = found ? questionsRaw(found.body) : [];
    const question = questions.find((one) => str(one['id']) === questionId);
    const options = list(question?.['options']);
    const optionIds: string[] = [];
    const others: string[] = [];
    for (const label of labels) {
      const option = options.find((one) => str(one['label']) === label || str(one['id']) === label);
      if (option) optionIds.push(str(option['id']));
      else if (label.trim() !== '') others.push(label);
    }
    return { questionId, optionIds, ...(others.length > 0 ? { other: others.join('\n') } : {}) };
  }

  /** The option of an approval a choice of Mozel's answers with (Orca's own id), else the first of that choice. */
  optionFor(requestId: string, choice: PermissionChoice['id'], option?: string): string | null {
    const found = this.requestOf(requestId);
    if (!found) return null;
    const options = list(found.body['options']);
    if (option && options.some((one) => str(one['id']) === option)) return option;
    const choices = options.map((one) => ({ own: str(one['id']), choice: choiceOf(one).id }));
    return choices.find((one) => one.choice === choice)?.own ?? choices.find((one) => (choice === 'allow-session' ? one.choice === 'allow' : choice === 'deny' ? one.choice === 'deny' : one.choice !== 'deny'))?.own ?? null;
  }

  /** How many items are kept (for a test). */
  get size(): number {
    return this.items.size;
  }
}

/**
 * The line of an item only a bot's chat journals (Orca 1.4.284's `agent-session-journal-bot-item-schemas.js`): an
 * automation it saved, a tool it added, a wait that ended, a run that could not start, a note on its items.
 */
function botLineOf(body: Rec): string {
  const automation = str(rec(body['automation'])['name']) || 'an automation';
  switch (str(body['kind'])) {
    case 'automation-saved': {
      const change = str(body['change']);
      return `${change === 'deleted' ? 'Deleted' : change === 'created' ? 'Saved' : change === 'paused' ? 'Paused' : 'Changed'} the automation ${automation}`;
    }
    case 'tool-added': {
      const tool = rec(body['tool']);
      return `Added the tool ${str(tool['name']) || 'a tool'}${str(tool['detail']) ? ` (${oneLine(str(tool['detail']), 120)})` : ''}`;
    }
    case 'wait-ended': {
      const ending = str(rec(body['ending'])['kind']);
      return `The wait ${automation} ended${ending ? `: ${ending.replace(/[-_]/g, ' ')}` : ''}`;
    }
    case 'automation-run-not-started':
      return oneLine(str(body['text']) || `A run of ${str(rec(rec(body['run'])['automation'])['name']) || 'an automation'} could not start: ${str(body['error'])}`, 400);
    case 'bot-item-note': {
      const entries = list(body['entries']);
      return entries.map((entry) => `#${num(entry['number']) ?? '?'} ${oneLine(str(entry['title']), 80)}: ${str(entry['event']).replace(/[-_]/g, ' ')}${str(entry['status']) ? ` (${str(entry['status']).replace(/_/g, ' ')})` : ''}`).join(' · ');
    }
    default:
      return '';
  }
}

/** A page an agent asks the user to open: an http or https address only, else nothing is offered. */
function safePage(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function bySequence(a: OrcaItem, b: OrcaItem): number {
  return a.sequence - b.sequence || a.sequenceIndex - b.sequenceIndex || a.observedAt - b.observedAt;
}

/** An item's id as an entry's in Mozel: as it is where it fits Mozel's ids, else a fixed short name. */
export function entryId(itemId: string): string {
  return fitsMozelId(itemId) ? itemId : shortId('i', itemId);
}

/** A status row of the provider retrying (Orca's `isNativeChatProviderRetryRow`). */
function isRetry(body: Rec): boolean {
  return body['kind'] === 'status' && str(rec(body['failure'])['kind']) === 'providerRetrying';
}

/**
 * The sends Orca holds and has not begun a turn for, by their message ids: `pending`, and `accepted` (Orca took it; the
 * real Orca writes the turn seconds later, and the message stood in no turn meanwhile). Their messages wait for their turn.
 */
/** How long a message of the user's no turn has claimed waits for its turn before it is told without one. */
const TURN_WAIT_MS = 60_000;

function takenUp(submissions: readonly Rec[]): Set<string> {
  return new Set(submissions.filter((one) => ['pending', 'accepted'].includes(str(one['dispatchState']))).map((one) => str(one['clientMessageId'])).filter((one) => one !== ''));
}

/** The store Orca keeps a chat's attachments in: `…/agent-session-attachments/<uuid>/<name>` (its `isChatAttachmentStorePath`). */
const ATTACHMENT_STORE = /(?:^|[\\/])agent-session-attachments[\\/][0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[\\/][^\\/]+$/i;
/** A whole path to a committed file of Orca's attachment store: what a message's `@` token may name, and all `readPaste` reads. */
export function isOrcaAttachmentPath(path: string): boolean {
  return path.length <= 4096 && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path) && ATTACHMENT_STORE.test(path) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path) && path.split(/[\\/]/).at(-1) !== '.upload.part';
}

/**
 * A message's words without the marks Orca's composer leaves where a picture was put (`[Image #1]`, one per picture the
 * message carries), as Orca's own chat shows them (its `native-chat-sent-image-prompt-markers`): a mark past the count,
 * and any inside backticks or a fence, stay; the blank lines and spaces a mark leaves at the ends go.
 */
export function withoutPictureMarks(text: string, pictures: number): string {
  if (pictures === 0 || !/\[Image #\d+\]/.test(text)) return text;
  let fenced = false;
  const lines = text.split('\n').map((line) => {
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) fenced = !fenced;
    if (fenced || /^ {0,3}(`{3,}|~{3,})/.test(line)) return line;
    return line.replace(/(`+)[\s\S]*?\1|\[Image #(\d+)\]/g, (whole, ticks: string | undefined, n: string | undefined) => (ticks === undefined && Number(n) >= 1 && Number(n) <= pictures ? '' : whole));
  });
  return lines
    .join('\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/^\n+|\n+$/g, '');
}

/** Claude Code's command envelope at the head of a message (`<command-name>…`), as Orca's own client reads it back. */
function commandEnvelope(text: string): { name: string; args: string } | null {
  const trimmed = text.trimStart();
  if (!trimmed.toLowerCase().startsWith('<command-')) return null;
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(trimmed)?.[1]?.trim();
  if (!name) return null;
  return { name, args: /<command-args>([\s\S]*?)<\/command-args>/.exec(trimmed)?.[1]?.trim() ?? '' };
}

function startsWithToken(text: string, token: string): boolean {
  return text.startsWith(token) && (text.length === token.length || /\s/.test(text[token.length] ?? ''));
}

/** What an edit's input says it changes, as a diff (Claude Code's Edit, MultiEdit and Write); '' for anything else. */
export function diffOfInput(name: string, input: unknown): string {
  const args = rec(input);
  const n = name.toLowerCase();
  if ((n === 'edit' || n === 'str_replace_editor') && typeof args['old_string'] === 'string' && typeof args['new_string'] === 'string') return diffOfTexts(args['old_string'], args['new_string']);
  if (n === 'multiedit')
    return list(args['edits'])
      .filter((one) => typeof one['old_string'] === 'string' && typeof one['new_string'] === 'string')
      .map((one) => diffOfTexts(str(one['old_string']), str(one['new_string'])))
      .filter((one) => one !== '')
      .join('\n');
  if ((n === 'write' || n === 'write_file') && typeof args['content'] === 'string') return diffOfTexts('', args['content']);
  return '';
}

/**
 * Words with pictures under them, as markdown the conversation draws: a file of this machine as a `file:` address (main
 * reads it, `agent:picture`), an `https:` address as a picture that waits for a press. Anything else is left out.
 */
function withPictures(text: string, pictures: ReadonlyArray<{ src: string; alt: string }>): string {
  const marks = pictures
    .map(({ src, alt }) => {
      const words = alt.replace(/[[\]\n]/g, ' ').trim() || 'A picture';
      if (/^\//.test(src)) return `![${words}](file://${encodeURI(src).replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
      if (/^https:\/\/[^\s()]+$/i.test(src)) return `![${words}](${src})`;
      return '';
    })
    .filter((one) => one !== '');
  return [text, ...marks].filter((one) => one !== '').join('\n\n');
}

/** The questions an item asks: its list, or itself as one (Orca's `agentSessionPromptQuestions`). */
function questionsRaw(body: Rec): Rec[] {
  const questions = list(body['questions']);
  if (questions.length > 0) return questions;
  return [{ id: str(body['freeTextQuestionId']) || 'q1', question: str(body['question']), options: body['options'], multiSelect: false, freeTextQuestionId: body['freeTextQuestionId'], freeTextInput: body['freeTextInput'] }];
}

function questionsOf(body: Rec): AgentQuestion[] {
  return questionsRaw(body).map((question) => ({
    id: str(question['id']),
    header: str(question['header']),
    question: str(question['question']),
    options: list(question['options']).map((option) => ({ label: str(option['label']) || str(option['id']), description: str(option['description']) })),
    multi: question['multiSelect'] === true,
    custom: str(question['freeTextQuestionId']) !== '' || Object.keys(rec(question['freeTextInput'])).length > 0,
  }));
}
