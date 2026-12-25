// A T3 Code thread as Mozel's conversation model (shared/agent.ts) sees it.
//
// T3's server sends a thread's projection once (`subscribeThread`'s snapshot), then one entity at a
// time: a run, a message, a turn item, a runtime request, a provider turn, the thread's own record.
// Each event's payload is the entity's current state. This file keeps those entities and turns each
// change into events of Mozel's model (`AgentEvent`), which the main process and the page apply with
// the same reducer. No I/O: the shapes come from recorded traffic (tests/fixtures/t3/) and T3 Code
// 0.1.11's contracts.

import { diffOfTexts, oneLine, type AgentAccess, type AgentEvent, type AgentQuestion, type AgentRequest, type PermissionChoice, type QueuedMessage, type ToolKind, type TurnEnd } from './agent.ts';
import type { ApprovalReach } from './approval-reach.ts';
import { fitsMozelId, shortId } from './t3-wire.ts';
import { FRAME_ID, FRAME_SCHEME } from './agent-hosts.ts';
import { shownWords } from './host-context.ts';
import { CLIP_KEPT_ELSEWHERE, clipsFromT3 } from './context-clip.ts';
import { cardLine, cardState, feedbackCard, linkCard, secretCard } from './t3-cards.ts';
import { type Json, num, obj, str, strOrNull, timeOf } from './json.ts';

/** An attachment id as T3 makes them (contracts' ChatAttachmentId): what Mozel asks T3 for to show the picture. */
export const T3_ATTACHMENT_ID = /^[a-z0-9_-]{1,128}$/i;

/** The height T3 asked for a page it shows (`#<px>` after its link), clamped to what a turn can hold. */
export function frameHeight(raw: unknown): string {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? `#${Math.round(Math.min(1200, Math.max(120, raw)))}` : '';
}

/**
 * A dynamic tool's output as T3's own client reads it (`compactDynamicToolOutput`'s readResult,
 * packages/shared/src/toolOutput.ts): JSON written as a string is parsed; an object is the answer
 * unless it carries `structuredContent`, `content` or a command's output after "Command output:",
 * which are read instead (in that order); of MCP content blocks, the first whose text (or nested text)
 * holds an object is the answer. At most four levels deep.
 */
export function toolData(raw: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4) return {};
  if (typeof raw === 'string') {
    try {
      return toolData(JSON.parse(raw), depth + 1);
    } catch {
      return {};
    }
  }
  if (Array.isArray(raw)) {
    for (const block of raw) {
      const text = block && typeof block === 'object' ? (block as Record<string, unknown>)['text'] : undefined;
      const inner = text && typeof text === 'object' ? ((text as Record<string, unknown>)['text'] ?? text) : text;
      const found = toolData(inner, depth + 1);
      if (Object.keys(found).length > 0) return found;
    }
    return {};
  }
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const printed = typeof r['output'] === 'string' ? r['output'] : '';
  const marker = printed.indexOf(COMMAND_OUTPUT);
  const content = r['structuredContent'] ?? r['content'] ?? (marker === -1 ? undefined : printed.slice(marker + COMMAND_OUTPUT.length));
  return content !== undefined ? toolData(content, depth + 1) : r;
}
/** Where T3's terminal tools put the command's output (toolOutput.ts TERMINAL_OUTPUT_MARKER). */
const COMMAND_OUTPUT = '\nCommand output:\n';

/** T3's runtime modes map one to one onto Mozel's four access levels. */
const ACCESS_OF_MODE: Record<string, AgentAccess> = { 'approval-required': 'supervised', 'auto-accept-edits': 'accept-edits', auto: 'auto', 'full-access': 'full' };
export const MODE_OF_ACCESS: Record<AgentAccess, string> = { supervised: 'approval-required', 'accept-edits': 'auto-accept-edits', auto: 'auto', full: 'full-access' };

const ACTIVE_RUN = new Set(['preparing', 'starting', 'running', 'waiting']);
const ENDED_RUN = new Set(['completed', 'interrupted', 'failed', 'cancelled', 'rolled_back']);
const ENDED_ITEM = new Set(['completed', 'failed', 'declined', 'cancelled', 'interrupted', 'expired']);
/** Mozel's own mark on an item T3 sent whole (`T3Thread.whole`). */
const WHOLE = 'mozelWhole';

/**
 * What T3 leaves out on the wire and sends when the item is asked for by itself (`getTurnItem`; its WireProjection.ts):
 * what a finished command printed, what a tool answered, what a finished edit changed.
 */
function withheld(item: Json): boolean {
  if (item[WHOLE] === true || !ENDED_ITEM.has(str(item['status']))) return false;
  const type = item['type'];
  if (type === 'command_execution') return item['outputOmitted'] === true && !str(item['id']).includes('workspace-preparation');
  if (type === 'dynamic_tool') return item['outputOmitted'] === true;
  return type === 'file_change' && item['status'] === 'completed' && diffOf(item) === null;
}

/** T3's approval decisions as Mozel's choices (the decision itself travels as the choice's option). */
const DECISION_CHOICE: Record<string, PermissionChoice['id']> = { accept: 'allow', acceptForSession: 'allow-session', acceptAlways: 'allow-session', decline: 'deny', cancel: 'deny' };
/** T3 Code's words for an approval asked under full access (its `fullAccessOverrideExplanation`) and for one it cannot take. */
const T3_ASK_RULE = "Full access skips approvals, but an ask rule in the agent's own settings matches this action, so it still asks. Remove or narrow that rule to stop these prompts.";
const T3_PROVIDER_CHECK = "Full access skips approvals, but the agent still stops for a few safety checks of its own that no setting can skip, such as a delete whose path it can't verify. T3 Code can't turn these off, so check the request and approve it if it's what you expect.";
const T3_GONE = 'Provider process is gone. Interrupt or restart the run to respond.';

const DEFAULT_CHOICES: PermissionChoice[] = [
  { id: 'allow', label: 'Allow', option: 'accept' },
  { id: 'allow-session', label: 'Allow for This Conversation', option: 'acceptForSession' },
  { id: 'deny', label: 'Deny', option: 'decline' },
  // T3's fourth answer (its More menu): the call is cancelled rather than refused.
  { id: 'deny', label: 'Cancel', option: 'cancel' },
];

/** T3 request kinds as Mozel tool kinds. */
const REQUEST_TOOL: Record<string, ToolKind> = { command: 'command', 'file-read': 'read', 'file-change': 'edit', 'mcp-elicitation': 'mcp', permission: 'other', dynamic_tool_call: 'mcp' };

/** One provider turn's usage, as T3 reports it at its end. */
interface TurnUsage {
  input: number;
  output: number;
  cached: number;
}

/** What Mozel has already been told about one item, so only changes are reported. */
interface Told {
  entry: string;
  kind: 'text' | 'thinking' | 'tool' | 'notice' | 'user' | 'todo' | 'none';
  sig: string;
  output: string;
  done: boolean;
}

/** Thread facts beyond its conversation, for the bar and the header. */
interface T3Facts {
  title: string;
  projectId: string;
  providerInstanceId: string;
  model: string | null;
  options: Array<{ id: string; value: unknown }>;
  runtimeMode: string;
  interactionMode: string;
  branch: string | null;
  worktreePath: string | null;
  archivedAt: number | null;
  lastVisitedAt: number | null;
  deletedAt: number | null;
  /** The thread this one was forked from (T3's fork from a run): its parent and the run; the fork's own projection starts empty. */
  forkedFrom: { threadId: string; runId: string } | null;
}

function factsOf(raw: unknown): T3Facts {
  const thread = obj(raw);
  const selection = obj(thread['modelSelection']);
  return {
    title: str(thread['title']),
    projectId: str(thread['projectId']),
    providerInstanceId: str(thread['providerInstanceId']) || str(selection['instanceId']),
    model: strOrNull(selection['model']),
    options: Array.isArray(selection['options']) ? (selection['options'] as unknown[]).map(obj).map((one) => ({ id: str(one['id']), value: one['value'] })).filter((one) => one.id !== '') : [],
    runtimeMode: str(thread['runtimeMode']) || 'full-access',
    interactionMode: str(thread['interactionMode']) || 'default',
    branch: strOrNull(thread['branch']),
    worktreePath: strOrNull(thread['worktreePath']),
    archivedAt: timeOf(thread['archivedAt']),
    lastVisitedAt: timeOf(thread['lastVisitedAt']),
    deletedAt: timeOf(thread['deletedAt']),
    forkedFrom: obj(thread['forkedFrom'])['type'] === 'run' && str(obj(thread['forkedFrom'])['threadId']) !== '' && str(obj(thread['forkedFrom'])['runId']) !== '' ? { threadId: str(obj(thread['forkedFrom'])['threadId']), runId: str(obj(thread['forkedFrom'])['runId']) } : null,
  };
}

/** The effort among a model selection's options (Claude's `effort`, Codex's `reasoningEffort`). */
export const EFFORT_OPTIONS = ['effort', 'reasoningEffort'];
export function effortOf(options: ReadonlyArray<{ id: string; value: unknown }>): string | null {
  const found = options.find((one) => EFFORT_OPTIONS.includes(one.id));
  return typeof found?.value === 'string' ? found.value : null;
}

const attachmentsOf = (message: Json): Json[] => (Array.isArray(message['attachments']) ? (message['attachments'] as unknown[]).map(obj) : []);
/** The pictures of a message, by the ids T3 keeps them under. */
const picturesOf = (message: Json): string[] => attachmentsOf(message).filter((one) => str(one['type']) === 'image' && T3_ATTACHMENT_ID.test(str(one['id']))).map((one) => str(one['id']));

/**
 * One T3 thread, kept as its entities, producing Mozel model events for each change. `snapshot` starts
 * it (again after a reconnect); `take` follows each stream event. Both return the events to apply, in
 * order, to a thread made with `newThread`.
 */
export class T3Thread {
  private runs = new Map<string, Json>();
  private items = new Map<string, Json>();
  /** The items of each run, and the user's message items by their message: a long thread holds thousands of items. */
  private runItems = new Map<string, Set<string>>();
  private userItems = new Map<string, string>();
  /** The items that run a sub-agent and have not ended: asked for with every change of a list. */
  private subagents = new Map<string, Json>();
  /** Turn ids by run and back (`turnOf`): a long id's short form is a hash. */
  private turnIds = new Map<string, string>();
  private runIds = new Map<string, string>();
  /** T3's plan records (`plan.updated`): whether a proposed plan still waits (`active`) or was built. */
  private plans = new Map<string, Json>();
  /** This thread's T3 provider sessions and provider threads (read to decide whether it may move to another provider). */
  private sessions = new Map<string, Json>();
  private providerThreads = new Map<string, Json>();
  private messages = new Map<string, Json>();
  private requests = new Map<string, Json>();
  private usage = new Map<string, TurnUsage>();
  private attempts = new Map<string, string>();
  private told = new Map<string, Told>();
  private turnsStarted = new Set<string>();
  private turnsEnded = new Set<string>();
  private shownRequests = new Map<string, string>();
  /** Cards shown for T3 items only the user answers (a secret, a link, a report): T3 item id to Mozel id. */
  private shownCards = new Map<string, string>();
  /** Items a fork inherited (a projected row's `visibility` other than `local`): their cards are answered where they were asked. */
  private inheritedItems = new Set<string>();
  /** Whether T3 lets Mozel answer a link request (the `access:write` scope): main sets it from what T3 granted. */
  linksAnswerable = false;
  private queueSig = '';
  private facts: T3Facts | null = null;
  private modelTold: string | null = null;
  private contextSig = '';
  private planShown: string | null = null;
  /** The last stream sequence taken: where a resubscription resumes. */
  sequence = 0;
  /** The thread's record as T3 last sent it. */
  get thread(): T3Facts | null {
    return this.facts;
  }

  /** Maps a T3 run id to the turn id in Mozel, and back (for a stop or a steer). */
  turnOf(runId: string): string {
    let turn = this.turnIds.get(runId);
    if (turn === undefined) {
      turn = fitsMozelId(runId) ? runId : shortId('r', runId);
      this.turnIds.set(runId, turn);
      this.runIds.set(turn, runId);
    }
    return turn;
  }
  runOfTurn(turn: string): string | null {
    const known = this.runIds.get(turn);
    if (known !== undefined && this.runs.has(known)) return known;
    for (const id of this.runs.keys()) if (this.turnOf(id) === turn) return id;
    return null;
  }

  private keepItem(item: Json): void {
    const id = str(item['id']);
    const run = str(item['runId']);
    const before = this.items.get(id);
    if (before && str(before['runId']) !== run) this.runItems.get(str(before['runId']))?.delete(id);
    this.items.set(id, item);
    let ids = this.runItems.get(run);
    if (!ids) this.runItems.set(run, (ids = new Set()));
    ids.add(id);
    const message = item['type'] === 'user_message' ? str(item['messageId']) : '';
    if (message !== '' && !this.userItems.has(message)) this.userItems.set(message, id);
    if (item['type'] === 'subagent' && !ENDED_ITEM.has(str(item['status']))) this.subagents.set(id, item);
    else this.subagents.delete(id);
  }
  private itemsOf(run: string): Json[] {
    return [...(this.runItems.get(run) ?? [])].map((id) => this.items.get(id)!);
  }
  /** The run's index among the thread's runs (T3 numbers turns by it for a diff). */
  ordinalOfTurn(turn: string): number | null {
    const run = this.runOfTurn(turn);
    return run ? num(this.runs.get(run)?.['ordinal']) : null;
  }
  /** T3's id of a request shown in Mozel under `requestId`. */
  requestOf(requestId: string): Json | null {
    for (const [id, mozelId] of this.shownRequests) if (mozelId === requestId) return this.requests.get(id) ?? null;
    return null;
  }
  /** T3's item for a card Mozel shows under `requestId` (a secret, a link, a report), while it waits. */
  cardOf(requestId: string): Json | null {
    for (const [id, mozelId] of this.shownCards) if (mozelId === requestId) return this.items.get(id) ?? null;
    return null;
  }
  /** A question request's questions as T3 sent them (on its item). */
  private questionsOf(requestId: string): Json[] {
    const request = this.requestOf(requestId);
    const item = request ? [...this.items.values()].find((one) => str(one['requestId']) === str(request['id'])) : undefined;
    return Array.isArray(item?.['questions']) ? (item['questions'] as unknown[]).map(obj) : [];
  }
  /** T3's id of a question Mozel names (the same id, or the short form of a long one). */
  questionIdOf(requestId: string, questionId: string): string {
    return str(this.questionsOf(requestId).find((q) => str(q['id']) === questionId || shortId('a', str(q['id'])) === questionId)?.['id']) || questionId;
  }
  /** What T3 is sent for a pressed option: its value when it has one, else its label. */
  optionValue(requestId: string, questionId: string, label: string): string {
    const question = this.questionsOf(requestId).find((q) => str(q['id']) === questionId || shortId('a', str(q['id'])) === questionId);
    const option = (Array.isArray(question?.['options']) ? (question['options'] as unknown[]).map(obj) : []).find((one) => str(one['label']) === label);
    return option && typeof option['value'] === 'string' ? option['value'] : label;
  }
  /**
   * Sub-agents working now: each unfinished `subagent` item, with its child thread (T3's id) when the
   * item names it, and its title. T3 runs a provider's sub-agent within its parent's run, so the child's
   * own shell row does not show it working, and Claude's items name no child
   * (`exposesSubagentThreadIds: false`): then the title links them.
   */
  subagentsAtWork(): Array<{ child: string | null; title: string }> {
    return [...this.subagents.values()].map((item) => ({ child: str(item['childThreadId']) || null, title: str(item['title']) }));
  }

  /**
   * Whether the thread may move to another provider (T3's `threadSupportsProviderHandoff`,
   * client-runtime threadWorkflows.ts): the capability of the thread's session; without one, not while
   * a run is working, yes for a thread with no runs or an imported one, else only while its active
   * provider thread is of the provider it names. False before the projection arrives (as in T3).
   */
  providerHandoff(): boolean {
    if (!this.thread0) return false;
    const thread = obj(this.thread0);
    const runs = [...this.runs.values()].sort((a, b) => (num(a['ordinal']) ?? 0) - (num(b['ordinal']) ?? 0));
    const active = runs.filter((run) => ACTIVE_RUN.has(str(run['status']))).at(-1) ?? null;
    const providerThreadId = strOrNull(active?.['providerThreadId']) ?? strOrNull(thread['activeProviderThreadId']);
    const providerThreads = [...this.providerThreads.values()];
    const activeProviderThread = providerThreadId === null ? null : (providerThreads.find((one) => str(one['id']) === providerThreadId) ?? null);
    const attached = activeProviderThread ?? providerThreads.find((one) => str(one['appThreadId']) === str(thread['id']) && strOrNull(one['providerSessionId']) !== null) ?? null;
    const sessionId = strOrNull(attached?.['providerSessionId']);
    const session = sessionId !== null ? (this.sessions.get(sessionId) ?? null) : ([...this.sessions.values()].filter((one) => str(one['status']) !== 'stopped' && str(one['status']) !== 'error').at(-1) ?? null);
    if (session !== null) return obj(obj(session['capabilities'])['sessions'])['supportsProviderSwitchingViaHandoff'] === true;
    if (active !== null) return false;
    if (thread['historyOrigin'] === 'v1_import' || this.runs.size === 0) return true;
    // A stopped, detached session is gone from the projection: T3 hands off from the saved history then.
    const instanceId = str(obj(thread['modelSelection'])['instanceId']);
    return providerThreads.some((one) => str(one['id']) === str(thread['activeProviderThreadId']) && str(one['appThreadId']) === str(thread['id']) && str(one['providerInstanceId']) === instanceId);
  }

  /** The working run that did not stop when asked (T3's `run_interrupt_request` with `unresponsiveAt`), or null: what a second Stop force-stops (T3's `orchestration.forceStopThread`). */
  unresponsiveRun(): string | null {
    const active = this.activeRun();
    if (!active) return null;
    for (const item of this.items.values()) if (str(item['type']) === 'run_interrupt_request' && item['unresponsiveAt'] && str(item['runId']) === active) return active;
    return null;
  }

  activeRun(): string | null {
    let best: Json | null = null;
    for (const run of this.runs.values()) if (ACTIVE_RUN.has(str(run['status'])) && (!best || (num(run['ordinal']) ?? 0) > (num(best['ordinal']) ?? 0))) best = run;
    return best ? str(best['id']) : null;
  }
  /** Runs waiting their turn, in T3's order: Mozel's queued messages. */
  queuedRuns(): Json[] {
    return [...this.runs.values()].filter((run) => str(run['status']) === 'queued').sort((a, b) => (num(a['queuePosition']) ?? num(a['ordinal']) ?? 0) - (num(b['queuePosition']) ?? num(b['ordinal']) ?? 0));
  }
  /** The proposed plan waiting to be built, if any: its id and markdown. */
  pendingPlan(): { planId: string; markdown: string } | null {
    const plans = [...this.items.values()].filter((item) => item['type'] === 'proposed_plan' && str(item['status']) !== 'running').sort((a, b) => (num(a['ordinal']) ?? 0) - (num(b['ordinal']) ?? 0));
    const last = plans.at(-1);
    if (!last) return null;
    // Built or replaced (T3's plan record says `completed`, `superseded`), it no longer waits. Without a
    // record, a plan waits only while the run that proposed it is the thread's last.
    const record = this.plans.get(str(last['planId']));
    if (record && str(record['status']) !== 'active' && str(record['status']) !== 'draft') return null;
    if (!record) {
      const latest = [...this.runs.values()].sort((a, b) => (num(b['ordinal']) ?? 0) - (num(a['ordinal']) ?? 0))[0];
      if (latest && str(latest['id']) !== str(last['runId'])) return null;
    }
    return { planId: str(last['planId']), markdown: str(last['markdown']) };
  }
  /** The files a turn's checkpoint names (T3's summary: path, kind, lines added and removed). */
  turnFiles(turn: string): Array<{ path: string; kind: string; additions: number; deletions: number }> {
    const run = this.runOfTurn(turn);
    const out: Array<{ path: string; kind: string; additions: number; deletions: number }> = [];
    for (const item of run === null ? [] : this.itemsOf(run)) {
      if (item['type'] !== 'checkpoint') continue;
      for (const file of Array.isArray(item['files']) ? (item['files'] as unknown[]).map(obj) : []) out.push({ path: str(file['path']), kind: str(file['kind']), additions: num(file['additions']) ?? 0, deletions: num(file['deletions']) ?? 0 });
    }
    return out;
  }
  /** The commands of the thread's last run whose output T3 withheld: read at once, so that opening one of them needs no wait. */
  withheldNow(): string[] {
    return this.itemsOf(this.lastRun() ?? '').filter((item) => item['type'] === 'command_execution' && withheld(item)).map((item) => str(item['id']));
  }
  /** Every item T3 withheld a part of (a conversation saved whole). */
  withheldItems(): string[] {
    return [...this.items.values()].filter(withheld).map((item) => str(item['id']));
  }
  /** T3's item behind a call shown in Mozel that T3 withheld a part of; null when there is nothing to fetch. */
  withheldItem(entry: string): string | null {
    for (const [id, item] of this.items) if (withheld(item) && shortId('c', id) === entry) return id;
    return null;
  }
  private lastRun(): string | null {
    let last: Json | null = null;
    for (const run of this.runs.values()) if (this.turnsStarted.has(str(run['id'])) && (!last || (num(run['ordinal']) ?? 0) > (num(last['ordinal']) ?? 0))) last = run;
    return last ? str(last['id']) : null;
  }

  /** The whole thread from a snapshot's projection: everything reported before is discarded. */
  snapshot(projection: unknown, sequence: number): AgentEvent[] {
    const p = obj(projection);
    this.runs.clear();
    this.items.clear();
    this.runItems.clear();
    this.userItems.clear();
    this.subagents.clear();
    this.messages.clear();
    this.requests.clear();
    this.usage.clear();
    this.attempts.clear();
    this.told.clear();
    this.turnsStarted.clear();
    this.turnsEnded.clear();
    this.shownRequests.clear();
    this.shownCards.clear();
    this.inheritedItems.clear();
    this.queueSig = '';
    this.modelTold = null;
    this.contextSig = '';
    this.planShown = null;
    this.sequence = sequence;
    const list = (key: string): Json[] => (Array.isArray(p[key]) ? (p[key] as unknown[]).map(obj) : []);
    for (const attempt of list('attempts')) this.attempts.set(str(attempt['id']), str(attempt['runId']));
    for (const run of list('runs')) this.runs.set(str(run['id']), run);
    for (const message of list('messages')) this.messages.set(str(message['id']), message);
    // A bounded snapshot sends rows as projected items (`{position, item}`); a full one sends the items themselves.
    for (const raw of list('turnItems')) {
      const item = raw['item'] && typeof raw['item'] === 'object' ? obj(raw['item']) : raw;
      if (str(item['id'])) this.keepItem(item);
      if (str(item['id']) && typeof raw['visibility'] === 'string' && raw['visibility'] !== 'local') this.inheritedItems.add(str(item['id']));
    }
    for (const request of list('runtimeRequests')) this.requests.set(str(request['id']), request);
    this.plans.clear();
    for (const plan of list('plans')) this.plans.set(str(plan['id']), plan);
    this.sessions.clear();
    for (const session of list('providerSessions')) this.sessions.set(str(session['id']), session);
    this.providerThreads.clear();
    for (const one of list('providerThreads')) this.providerThreads.set(str(one['id']), one);
    for (const turn of list('providerTurns')) this.keepUsage(turn, null);
    this.thread0 = p['thread'] ?? null;
    return this.again();
  }

  private thread0: unknown = null;

  /**
   * Older items of a thread opened in a bounded window (T3's history pages, `{position, item}` each): kept, and told by
   * `again` once every page is in (each telling is the whole thread from its start).
   */
  addHistory(rows: unknown[]): void {
    for (const raw of rows) {
      const row = obj(raw);
      const item = row['item'] && typeof row['item'] === 'object' ? obj(row['item']) : row;
      if (str(item['id']) && !this.items.has(str(item['id']))) this.keepItem(item);
      if (str(item['id']) && typeof row['visibility'] === 'string' && row['visibility'] !== 'local') this.inheritedItems.add(str(item['id']));
    }
  }

  /** Whether anything of a run is kept. */
  has(runId: string): boolean {
    return this.runs.has(runId) || this.runItems.has(runId);
  }

  /** Everything kept, told from the start (after a snapshot or more history); what was reported before is discarded. */
  again(): AgentEvent[] {
    return [...this.retold()].flat();
  }

  /** The same a run at a time, for who has something else to do in between. Until the last, nothing else is asked of this thread. */
  *retold(): Generator<AgentEvent[]> {
    this.told.clear();
    this.turnsStarted.clear();
    this.turnsEnded.clear();
    this.shownRequests.clear();
    this.shownCards.clear();
    this.queueSig = '';
    this.modelTold = null;
    this.contextSig = '';
    this.planShown = null;
    this.facts = null;
    // An item whose run the projection omitted (a bounded window, a history page) still belongs to an ended turn, which
    // lasted from its first item to its last.
    const omitted = new Map<string, Json>();
    let looked = 0;
    for (const item of this.items.values()) {
      if ((looked += 1) % 1_000 === 0) yield [];
      const runId = str(item['runId']);
      if (!runId || this.runs.has(runId)) continue;
      const began = item['startedAt'];
      const ended = item['completedAt'] ?? item['updatedAt'];
      const run = omitted.get(runId);
      if (!run) omitted.set(runId, { id: runId, status: 'completed', ordinal: Math.floor((num(item['ordinal']) ?? 0) / 1_000_000), requestedAt: began, startedAt: began, completedAt: ended });
      else {
        if ((timeOf(began) ?? Infinity) < (timeOf(run['startedAt']) ?? Infinity)) Object.assign(run, { requestedAt: began, startedAt: began });
        if ((timeOf(ended) ?? 0) > (timeOf(run['completedAt']) ?? 0)) run['completedAt'] = ended;
      }
    }
    for (const [runId, run] of omitted) this.runs.set(runId, run);
    let out: AgentEvent[] = [];
    if (this.thread0) out.push(...this.threadChanged(this.thread0));
    // Every run in order, with what was said and done in it, then what still waits.
    const runs = [...this.runs.values()].sort((a, b) => (num(a['ordinal']) ?? 0) - (num(b['ordinal']) ?? 0));
    const loose = [...this.items.values()].filter((item) => !this.runs.has(str(item['runId']))).sort(byOrdinal);
    // History T3 imported from the agent's own program (its AgentSessionImporter: run-less messages and
    // items, the thread's `historyOrigin: v1_import`) has no runs: each user message starts its own
    // ended turn, so it reads as the original conversation. Anything before the first one stays loose.
    let open: { at: number } | null = null;
    const closeHistory = (): void => {
      if (open) out.push({ type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: open.at });
      open = null;
    };
    for (const item of loose) {
      const at = timeOf(item['completedAt']) ?? timeOf(item['startedAt']) ?? 0;
      if (item['type'] === 'user_message' && str(item['runId']) === '') {
        closeHistory();
        out.push({ type: 'turn-started', turn: this.turnOf(`history:${str(item['id'])}`), at: timeOf(item['startedAt']) ?? 0, before: null });
        open = { at };
      }
      out.push(...this.itemChanged(item));
      if (open) open = { at: Math.max(open.at, at) };
    }
    closeHistory();
    for (const run of runs) {
      yield out;
      out = this.runChanged(run, true);
    }
    yield out;
    out = [...this.queueChanged()];
    for (const request of this.requests.values()) out.push(...this.requestChanged(request));
    out.push(...this.planChanged());
    yield out;
  }

  /** One stream item (`{kind: 'event', sequence, event}`); a snapshot item goes to `snapshot`. */
  take(value: unknown): AgentEvent[] {
    const item = obj(value);
    const sequence = num(item['sequence']);
    if (sequence !== null) {
      // An event already taken (a resubscription from an earlier point) changes nothing.
      if (sequence <= this.sequence) return [];
      this.sequence = sequence;
    }
    if (item['kind'] !== 'event') return [];
    const event = obj(item['event']);
    const payload = obj(event['payload']);
    const type = str(event['type']);
    switch (type) {
      case 'thread.created':
      case 'thread.metadata-updated':
      case 'thread.updated':
        return [...this.threadChanged(payload), ...this.planChanged()];
      // Another provider took over the thread (T3's `thread.provider-switched`): the record with its new provider.
      case 'thread.provider-switched':
        return [...this.threadChanged(this.thread0 ? { ...obj(this.thread0), ...payload } : payload), ...this.planChanged()];
      case 'plan.updated':
        this.plans.set(str(payload['id']), payload);
        return this.planChanged();
      case 'thread.visit-recorded':
      case 'thread.marked-unread':
        return this.visited(type, payload);
      case 'run.created':
      case 'run.updated': {
        this.runs.set(str(payload['id']), payload);
        return [...this.runChanged(payload, false), ...this.queueChanged(), ...this.planChanged()];
      }
      case 'run-attempt.created':
      case 'run-attempt.updated':
        this.attempts.set(str(payload['id']), str(payload['runId']));
        return [];
      case 'message.updated':
        return this.messageChanged(payload);
      case 'turn-item.updated':
        this.keepItem(payload);
        return [...this.itemChanged(payload), ...this.planChanged()];
      case 'runtime-request.updated':
        this.requests.set(str(payload['id']), payload);
        return this.requestChanged(payload);
      case 'provider-turn.updated':
        return this.keepUsage(payload, strOrNull(event['runId']));
      case 'provider-session.attached':
      case 'provider-session.updated':
        if (str(payload['id'])) this.sessions.set(str(payload['id']), payload);
        return this.modelSaid(strOrNull(payload['model']));
      case 'provider-session.detached':
        this.sessions.delete(str(payload['providerSessionId']));
        return [];
      case 'provider-thread.updated':
        if (str(payload['id'])) this.providerThreads.set(str(payload['id']), payload);
        // As T3's own reducer (orchestrationV2Projection.ts): a provider thread that is not a queued seat
        // (contracts' isQueuedProviderThreadPlaceholder) becomes the active one; `providerHandoff` reads that.
        if (this.thread0 && str(payload['id']) && str(payload['appThreadId']) === str(obj(this.thread0)['id']) && !queuedSeat(payload)) this.thread0 = { ...obj(this.thread0), activeProviderThreadId: str(payload['id']) };
        return [];
      default:
        // One field of the thread's record changed (`thread.interaction-mode-updated`,
        // `thread.runtime-mode-updated`, `thread.model-selection-updated`, …): the record with that field.
        if (type.startsWith('thread.') && type.endsWith('-updated') && this.thread0) return [...this.threadChanged({ ...obj(this.thread0), ...payload }), ...this.planChanged()];
        return [];
    }
  }

  // ----- the thread's own record -----

  private threadChanged(raw: unknown): AgentEvent[] {
    const next = factsOf(raw);
    const before = this.facts;
    this.facts = next;
    // A later replay starts from the record as it is now.
    this.thread0 = raw;
    const out: AgentEvent[] = [];
    const settings: Extract<AgentEvent, { type: 'settings' }> = { type: 'settings' };
    if (!before || before.title !== next.title) settings.title = next.title || 'New thread';
    if (!before || before.model !== next.model) settings.model = next.model;
    const effort = effortOf(next.options);
    if (!before || effortOf(before.options) !== effort) settings.effort = effort;
    const access = ACCESS_OF_MODE[next.runtimeMode] ?? 'full';
    if (!before || before.runtimeMode !== next.runtimeMode) settings.access = access;
    if (!before || before.interactionMode !== next.interactionMode) settings.plan = next.interactionMode === 'plan';
    if (Object.keys(settings).length > 1) out.push(settings);
    return out;
  }

  private visited(type: string, payload: Json): AgentEvent[] {
    if (type === 'thread.marked-unread') return [{ type: 'unseen' }];
    const at = timeOf(payload['lastVisitedAt']) ?? timeOf(payload['visitedAt']);
    if (at === null || !this.facts) return [{ type: 'seen' }];
    this.facts = { ...this.facts, lastVisitedAt: at };
    return [{ type: 'seen' }];
  }

  /** After a snapshot: what ended after the last visit is unread, as in T3's own clients. */
  unseenAfterSnapshot(): boolean {
    const visited = this.facts?.lastVisitedAt ?? null;
    let last: number | null = null;
    for (const run of this.runs.values()) {
      const ended = timeOf(run['completedAt']);
      if (ended !== null && (last === null || ended > last)) last = ended;
    }
    return last !== null && (visited === null || last > visited);
  }

  private modelSaid(model: string | null): AgentEvent[] {
    if (!model || model === this.modelTold) return [];
    this.modelTold = model;
    return [{ type: 'session', sessionRef: null, model }];
  }

  // ----- runs: Mozel's turns -----

  private runChanged(run: Json, replay: boolean): AgentEvent[] {
    const id = str(run['id']);
    const status = str(run['status']);
    const turn = this.turnOf(id);
    const out: AgentEvent[] = [];
    if (status === 'queued') return out;
    const begun = ACTIVE_RUN.has(status) || ENDED_RUN.has(status);
    // A run that ended before it began (a queued message withdrawn) was never a turn.
    if (!begun || (ENDED_RUN.has(status) && !this.turnsStarted.has(id) && timeOf(run['startedAt']) === null && !this.hasItems(id))) return out;
    if (!this.turnsStarted.has(id)) {
      // Mozel has one turn at a time: a turn still open when the next begins is ended with T3's last status.
      for (const other of this.turnsStarted) if (!this.turnsEnded.has(other) && other !== id) out.push(...this.endRun(this.runs.get(other) ?? { id: other, status: 'completed' }));
      this.turnsStarted.add(id);
      out.push({ type: 'turn-started', turn, at: timeOf(run['requestedAt']) ?? timeOf(run['startedAt']) ?? 0, before: null });
      const model = strOrNull(obj(run['modelSelection'])['model']);
      if (model) out.push(...this.modelSaid(model));
      // What was said and done in it so far, in order (a replay, or items that arrived before the run).
      const items = this.itemsOf(id).sort(byOrdinal);
      const userId = str(run['userMessageId']);
      if (userId && !items.some((item) => item['type'] === 'user_message' && str(item['messageId']) === userId)) {
        const message = this.messages.get(userId);
        if (message) out.push(...this.userSaid(userId, this.userText(str(message['text']), userId, message), timeOf(message['createdAt']) ?? 0, message));
      }
      for (const item of items) out.push(...this.itemChanged(item));
      if (replay) for (const message of this.messages.values()) if (str(message['runId']) === id && message['role'] === 'assistant') out.push(...this.messageChanged(message));
    }
    if (ENDED_RUN.has(status) && !this.turnsEnded.has(id)) out.push(...this.endRun(run));
    return out;
  }

  private hasItems(runId: string): boolean {
    return this.itemsOf(runId).some((item) => item['type'] !== 'user_message');
  }

  private endRun(run: Json): AgentEvent[] {
    const id = str(run['id']);
    this.turnsEnded.add(id);
    const status = str(run['status']);
    const ended: TurnEnd = status === 'failed' ? 'failed' : status === 'completed' ? 'completed' : 'interrupted';
    const usage = this.usage.get(id) ?? null;
    // What went wrong, in T3's words: the run's last error item.
    let error: string | null = null;
    if (ended === 'failed') {
      const failures = this.itemsOf(id).filter((item) => item['type'] === 'error').sort(byOrdinal);
      error = failures.length > 0 ? str(obj(failures.at(-1)!['failure'])['message']) || 'The run failed' : 'The run failed';
    }
    const out: AgentEvent[] = [{ type: 'turn-ended', status: ended, error, usage, cost: null, at: timeOf(run['completedAt']) ?? 0 }];
    const files = this.turnFiles(this.turnOf(id));
    if (files.length > 0) out.push({ type: 'checkpoint', turn: this.turnOf(id), after: null, files: files.length });
    return out;
  }

  private queueChanged(): AgentEvent[] {
    const queue: QueuedMessage[] = this.queuedRuns().map((run) => {
      const message = this.messages.get(str(run['userMessageId']));
      const item = this.itemsOf(str(run['id'])).find((one) => one['type'] === 'user_message');
      const record = message ?? item ?? {};
      return { id: this.turnOf(str(run['id'])), text: this.userText(str(record['text']), str(run['userMessageId']), record), images: picturesOf(record) };
    });
    const sig = JSON.stringify(queue);
    if (sig === this.queueSig) return [];
    this.queueSig = sig;
    return [{ type: 'queue', queue }];
  }

  private keepUsage(turn: Json, runId: string | null): AgentEvent[] {
    const run = runId ?? this.attempts.get(str(turn['runAttemptId'])) ?? null;
    const out: AgentEvent[] = [];
    const total = obj(turn['turnTokenUsage']);
    if (run && Object.keys(total).length > 0) {
      const input = num(total['inputTokens']) ?? 0;
      this.usage.set(run, { input, output: num(total['outputTokens']) ?? 0, cached: num(total['cachedInputTokens']) ?? 0 });
    }
    const live = obj(turn['tokenUsage']);
    const used = num(live['usedTokens']);
    const window = num(live['maxTokens']);
    if (used !== null && window !== null && window > 0) {
      const sig = `${used}/${window}`;
      if (sig !== this.contextSig) {
        this.contextSig = sig;
        out.push({ type: 'context', used, window });
      }
    }
    if (strOrNull(turn['model'])) out.push(...this.modelSaid(strOrNull(turn['model'])));
    return out;
  }

  // ----- messages and items -----

  /** A message's text: the item's own, or its message's when T3 omitted it from the item (`textOmitted`). */
  private textOf(item: Json): string {
    const own = str(item['text']);
    if (own !== '' || !item['textOmitted']) return own;
    return str(this.messages.get(str(item['messageId']))?.['text']);
  }

  private ready(runId: string): boolean {
    // An item of a run Mozel has not started yet waits for it (the run says when it starts); an item without a run is shown.
    return runId === '' || !this.runs.has(runId) ? runId === '' : this.turnsStarted.has(runId);
  }

  private messageChanged(message: Json): AgentEvent[] {
    const id = str(message['id']);
    this.messages.set(id, message);
    const runId = str(message['runId']);
    if (!this.ready(runId)) {
      // A message of a run waiting its turn is a queued message.
      return this.runs.has(runId) && str(this.runs.get(runId)!['status']) === 'queued' ? this.queueChanged() : [];
    }
    if (message['role'] === 'user') return this.userSaid(id, this.userText(str(message['text']), id, message), timeOf(message['createdAt']) ?? 0, message);
    if (message['role'] !== 'assistant') return [];
    return this.said(shortId('m', id), str(message['text']), message['streaming'] !== true);
  }

  /** A user message's text as the bubble shows it: chips a page or board put in the field (`mozel-clip` links) become blocks again from the records T3 keeps with the message (shared/context-clip.ts), then Mozel's other context links are removed (`shownWords`). */
  private userText(text: string, messageId: string, record: Json): string {
    const context = this.messages.get(messageId)?.['context'] ?? record['context'];
    return shownWords(clipsFromT3(text, context));
  }

  private userSaid(messageId: string, text: string, at: number, record: Json): AgentEvent[] {
    const entry = shortId('u', messageId);
    // Author and delivery, as T3's client reads them (client-runtime `resolveUserMessagePresentation`):
    // the message record says who made it, the item says the schedule and intent. Either may arrive
    // first, so both are checked each time, and a change (the item after the message) is reported again.
    const message = this.messages.get(messageId) ?? record;
    const item = this.items.get(this.userItems.get(messageId) ?? '') ?? record;
    const sender: 'agent' | 'automation' | 't3code' | null = str(item['scheduledTaskId']) !== '' ? 'automation' : str(message['createdBy']) === 'agent' ? (str(message['creationSource']) === 'server' ? 't3code' : 'agent') : null;
    // The provider woke its own agent (Claude Code's `task_notification`: a background command or agent
    // ended, T3's `agent:provider` message): not a person's or another agent's words, so a quiet line at the turn's start.
    const woke = sender === 'agent' && str(message['creationSource']) === 'provider';
    const intent = str(item['inputIntent']);
    const steer = intent === 'steer' || intent === 'promoted_queued_to_steer';
    const told = this.told.get(entry);
    const sig = `${woke ? 'woke' : (sender ?? '')}|${steer ? 'steer' : ''}`;
    // Reported first from a record without the chips' contents (an item before its message), again once they arrive.
    const fuller = told !== undefined && told.sig.includes(CLIP_KEPT_ELSEWHERE) && !text.includes(CLIP_KEPT_ELSEWHERE);
    if (told && told.output === sig && !fuller) return [];
    // Attached pictures are shown (main fetches each from T3 when the page draws it, and keeps no copy);
    // other files are named (the bytes stay with T3).
    const pictures = picturesOf(record);
    const named = attachmentsOf(record).filter((one) => !pictures.includes(str(one['id']))).map((one) => str(one['name']) || str(one['fileName'])).filter((name) => name !== '');
    const words = told && !fuller ? told.sig : named.length > 0 ? `${text}${text ? '\n\n' : ''}${named.map((name) => `[${name}]`).join(' ')}` : text;
    this.told.set(entry, { entry, kind: 'user', sig: words, output: sig, done: true });
    if (woke) return [{ type: 'user', id: entry, text: words, images: pictures, at, origin: 'behind' }];
    return [{ type: 'user', id: entry, text: words, images: pictures, at, ...(sender ? { sender } : {}), ...(steer ? { steer: true } : {}) }];
  }

  private said(entry: string, text: string, done: boolean): AgentEvent[] {
    const told = this.told.get(entry);
    if (told && told.sig === text && told.done === done) return [];
    this.told.set(entry, { entry, kind: 'text', sig: text, output: '', done });
    if (!told && text === '' && !done) return [];
    return [{ type: 'text', id: entry, text, append: false, done, parent: null }];
  }

  private itemChanged(item: Json): AgentEvent[] {
    const runId = str(item['runId']);
    if (!this.ready(runId)) return [];
    const type = str(item['type']);
    const id = str(item['id']);
    const status = str(item['status']);
    const ended = ENDED_ITEM.has(status);
    const parent = this.parentOf(item);
    const at = timeOf(item['startedAt']) ?? 0;
    switch (type) {
      case 'user_message':
        return this.userSaid(str(item['messageId']) || id, this.userText(this.textOf(item), str(item['messageId']), item), at, item);
      case 'assistant_message':
        return this.said(shortId('m', str(item['messageId']) || id), this.textOf(item), ended && item['streaming'] !== true);
      case 'reasoning':
        return this.thought(shortId('k', id), str(item['text']), ended && item['streaming'] !== true, parent);
      case 'proposed_plan':
        return this.said(shortId('p', id), str(item['markdown']), ended && item['streaming'] !== true);
      case 'todo_list': {
        const steps = Array.isArray(item['steps']) ? (item['steps'] as unknown[]).map(obj) : [];
        const todos = steps.map((step) => ({ text: str(step['text']), status: step['status'] === 'completed' ? 'done' : step['status'] === 'running' ? 'active' : 'pending' }));
        const sig = JSON.stringify(todos);
        const told = this.told.get(id);
        if (told?.sig === sig) return [];
        this.told.set(id, { entry: id, kind: 'todo', sig, output: '', done: true });
        // In the turn's flow as one of its calls, as T3 shows it: progress and the current step in its
        // title, the whole list when opened.
        const done = todos.filter((todo) => todo.status === 'done').length;
        const active = todos.find((todo) => todo.status === 'active') ?? todos.find((todo) => todo.status === 'pending');
        const lines = todos.map((todo) => `${todo.status === 'done' ? '[x]' : todo.status === 'active' ? '[>]' : '[ ]'} ${todo.text}`).join('\n');
        return this.tool(item, { name: 'Todo list', tool: 'todo', title: `${done} of ${todos.length}${active ? ` · ${active.text}` : ''}`, detail: lines, path: null }, parent, at);
      }
      case 'command_execution': {
        const input = str(item['input']);
        // T3 preparing the thread's folder (a worktree, its setup): shown only when it failed.
        if (id.includes('workspace-preparation')) return str(item['status']) === 'failed' ? this.notice(id, 'error', `The workspace could not be made ready${str(item['output']) ? `: ${oneLine(str(item['output']), 200)}` : ''}`) : [];
        return this.tool(item, { name: 'Command', tool: 'command', title: oneLine(input, 120), detail: input, path: null }, parent, at);
      }
      case 'file_change': {
        const file = str(item['fileName']);
        return this.tool(item, { name: 'Edit', tool: 'edit', title: file.split('/').filter(Boolean).pop() ?? file, detail: file, path: file || null }, parent, at);
      }
      case 'file_search':
        return this.tool(item, { name: 'Search', tool: 'search', title: str(item['pattern']) || 'Files', detail: str(item['pattern']), path: null }, parent, at);
      case 'web_search': {
        const patterns = Array.isArray(item['patterns']) ? (item['patterns'] as unknown[]).map(str).filter(Boolean) : [];
        return this.tool(item, { name: 'Web search', tool: 'web', title: patterns.join(', ') || 'The web', detail: patterns.join('\n'), path: null }, parent, at);
      }
      case 'dynamic_tool': {
        const name = str(item['toolName']) || 'Tool';
        // A question the agent asks (Claude's AskUserQuestion): its row shows what was asked and, once
        // answered, the user's choice (T3's work row with the answer after the question), from the request's
        // own item of the same call.
        if (QUESTION_TOOLS.has(name)) return this.questionRow(item, parent, at);
        const data = toolData(item['output']);
        const done = ENDED_ITEM.has(str(item['status']));
        // Text the agent shows the user along the way (T3's send_to_user): shown as text, not as a call (T3's sent-message row).
        if (name.endsWith('send_to_user') && typeof data['sentMessage'] === 'string' && data['sentMessage'].trim() !== '') return this.said(shortId('m', id), data['sentMessage'], done);
        // A page the agent made and showed (T3's html_render): its title and a link that opens it beside.
        const page = obj(data['htmlRender']);
        if (name.endsWith('html_render') && FRAME_ID.test(str(page['attachmentId']))) {
          const title = str(page['title']) || str(obj(item['input'])['title']) || 'A page';
          return this.said(shortId('m', id), `**${title.replace(/[*_`[\]]/g, '')}**\n\n[Open in Mozel](${FRAME_SCHEME}${str(page['attachmentId'])}${frameHeight(page['height'])})`, true);
        }
        const out = this.tool(item, { name, tool: name.startsWith('mcp') ? 'mcp' : 'other', title: str(item['title']) || name, detail: jsonWords(item['input']), path: strOrNull(item['viewedImagePath']) }, parent, at);
        // A picture it viewed or made: drawn in the conversation (T3's viewed-images strip), not only named.
        const viewed = str(item['viewedImagePath']);
        if (viewed !== '' && done && /\.(png|jpe?g|gif|webp)$/i.test(viewed)) out.push(...this.said(shortId('m', `${id}:image`), `![](${viewed.replace(/[()\s]/g, (c) => (c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c)))})`, true));
        return out;
      }
      case 'subagent': {
        const prompt = str(item['prompt']);
        return this.tool(item, { name: 'Agent', tool: 'agent', title: oneLine(str(item['title']) || prompt, 120) || 'A helper agent', detail: prompt, path: null }, parent, at);
      }
      case 'approval_request':
      case 'user_input_request': {
        const request = this.requests.get(str(item['requestId']));
        const out = request ? this.requestChanged(request) : [];
        // Answered: the answer goes on the row of the call that asked (or a row of its own when no call asked).
        if (type === 'user_input_request' && item['questionAnswer']) {
          const asker = this.askerOf(item);
          out.push(...(asker ? this.questionRow(asker, this.parentOf(asker), timeOf(asker['startedAt']) ?? at) : this.questionRow(item, parent, at)));
        }
        return out;
      }
      case 'error': {
        const failure = obj(item['failure']);
        const retry = obj(item['retry']);
        const attempt = num(retry['attempt']);
        const words = `${str(failure['message']) || 'The provider failed'}${attempt !== null ? ` (trying again, ${attempt}${num(retry['maxAttempts']) !== null ? ` of ${String(retry['maxAttempts'])}` : ''})` : ''}`;
        return this.notice(id, attempt !== null ? 'warn' : 'error', words);
      }
      case 'system_notice':
        return this.notice(id, item['level'] === 'error' ? 'error' : item['level'] === 'warning' || item['level'] === 'warn' ? 'warn' : 'info', str(item['message']));
      // T3's notification (a background task, command, monitor or delegated task that finished or changed)
      // carries its text in `summary` and `detail` (contracts/orchestrationV2.ts), not in `message` (which
      // would show every one as "A notification"). Without text it gets no row.
      case 'notification': {
        const outcome = str(item['outcome']);
        const words = [str(item['summary']) || str(item['message']) || str(item['title']), str(item['detail'])].filter((one) => one.trim() !== '').join(' · ');
        return this.notice(id, outcome === 'failed' ? 'warn' : 'info', oneLine(words, 280));
      }
      case 'compaction': {
        const before = num(item['beforeTokenCount']);
        const after = num(item['afterTokenCount']);
        // The compaction summary, when T3 has it (its own divider shows it behind a press): its first lines.
        const summary = oneLine(str(item['summary']), 280);
        return this.notice(id, 'info', `The context was compacted${before !== null && after !== null ? ` (${before} to ${after} tokens)` : ''}${summary ? `: ${summary}` : ''}`);
      }
      // A requested stop is shown once, by its result; the request only when the provider did not confirm it in time.
      case 'run_interrupt_request':
        return item['unresponsiveAt'] ? this.notice(id, 'warn', 'It has not stopped yet: press Stop again to force it to stop') : [];
      case 'run_interrupt_result':
        // T3's own divider ("Run interrupted · Stopped by user"), one thin line, not a box.
        return this.notice(id, 'info', `Run interrupted · ${str(item['message']) || 'Stopped by user'}`, true);
      case 'handoff':
        return this.notice(id, 'info', `Handed to ${str(item['toModel']) || str(item['toProviderInstanceId']) || 'another agent'}`);
      case 'fork':
        return this.notice(id, 'info', 'Branched into another thread');
      case 'thread_created':
        return this.notice(id, 'info', `Started another thread on ${str(item['targetModel']) || 'another agent'}`);
      // What only the user answers (a secret, a link, a report): its own card while it waits, answered
      // through T3's calls (main/t3/link.ts); once answered, here or in T3, the card goes and a line says how it ended.
      case 'secret_request':
      case 'link_request':
      case 'feedback_request':
        return this.cardChanged(item, id);
      default:
        return [];
    }
  }

  /** A secret, link or report card: shown while it waits here, removed when answered, its ending as a line. */
  private cardChanged(item: Json, id: string): AgentEvent[] {
    const state = cardState(item, this.inheritedItems.has(id));
    const shown = this.shownCards.get(id);
    if (state.kind === 'pending') {
      if (shown !== undefined) return [];
      const mozelId = shortId('h', id);
      const at = timeOf(item['startedAt']) ?? timeOf(item['updatedAt']) ?? 0;
      const type = str(item['type']);
      const request: AgentRequest = type === 'secret_request' ? secretCard(mozelId, item, at) : type === 'link_request' ? linkCard(mozelId, item, this.linksAnswerable, at) : feedbackCard(mozelId, item, at);
      this.shownCards.set(id, mozelId);
      return [{ type: 'request', request }];
    }
    const out: AgentEvent[] = [];
    if (shown !== undefined) {
      this.shownCards.delete(id);
      out.push({ type: 'request-gone', id: shown });
    }
    // The line in the turn: T3's own row for it (what was asked, how it ended); updated when it changes.
    const entry = shortId('n', id);
    const text = cardLine(item, state);
    const told = this.told.get(entry);
    if (told?.sig === text) return out;
    this.told.set(entry, { entry, kind: 'notice', sig: text, output: '', done: true });
    out.push({ type: 'notice', id: entry, level: 'info', text });
    return out;
  }

  private parentOf(item: Json): string | null {
    const parent = str(item['parentItemId']);
    if (!parent) return null;
    const told = this.told.get(shortId('c', parent));
    return told ? told.entry : null;
  }

  private thought(entry: string, text: string, done: boolean, parent: string | null): AgentEvent[] {
    const told = this.told.get(entry);
    if (told && told.sig === text && told.done === done) return [];
    this.told.set(entry, { entry, kind: 'thinking', sig: text, output: '', done });
    if (!told && text === '' && !done) return [{ type: 'thinking', id: entry, text: '', append: false, done: false, parent }];
    return [{ type: 'thinking', id: entry, text, append: false, done, parent }];
  }

  private notice(id: string, level: 'info' | 'warn' | 'error', text: string, divider = false): AgentEvent[] {
    const entry = shortId('n', id);
    if (this.told.has(entry) || text.trim() === '') return [];
    this.told.set(entry, { entry, kind: 'notice', sig: text, output: '', done: true });
    return [{ type: 'notice', id: entry, level, text, ...(divider ? { divider: true } : {}) }];
  }

  /** A question row: the questions as its title and, once answered, the answer as its output (after the question) and each question with its answer as its detail. `call` is the row's item (the provider's call, else the request's own item); the questions come from the call's input or the request's item. */
  private questionRow(call: Json, parent: string | null, at: number): AgentEvent[] {
    const request = str(call['type']) === 'user_input_request' ? call : this.requestItemOf(call);
    const asked = questionsOf(call, request);
    const answer = request ? obj(request['questionAnswer']) : {};
    const given = obj(answer['answers']);
    const texts = obj(answer['questionTextById']);
    const pairs = asked.length > 0 ? asked.map((q) => ({ q: q.question, a: answerText(given[q.id] ?? given[q.question]) })) : Object.keys(given).map((key) => ({ q: str(texts[key]) || key, a: answerText(given[key]) }));
    const answered = pairs.filter((one) => one.a !== '');
    const title = oneLine(pairs.map((one) => one.q).filter(Boolean).join(' · '), 200) || 'A question';
    const detail = pairs.length > 1 && answered.length > 0 ? pairs.map((one) => `${one.q}\n→ ${one.a || '(no answer)'}`).join('\n\n') : '';
    const output = answered.map((one) => one.a).join(' · ');
    return this.tool(call, { name: str(call['toolName']) || 'Question', tool: 'question', title, detail, path: null }, parent, at, output);
  }

  /** The provider call a question request belongs to (same native id), if T3 shows one. */
  private askerOf(request: Json): Json | null {
    const native = str(obj(request['nativeItemRef'])['nativeId']);
    if (native === '') return null;
    return [...this.items.values()].find((one) => str(one['type']) === 'dynamic_tool' && QUESTION_TOOLS.has(str(one['toolName'])) && str(obj(one['nativeItemRef'])['nativeId']) === native) ?? null;
  }

  /** The question request's item for a provider call (same native id), if T3 has made it. */
  private requestItemOf(call: Json): Json | null {
    const native = str(obj(call['nativeItemRef'])['nativeId']);
    if (native === '') return null;
    return [...this.items.values()].find((one) => str(one['type']) === 'user_input_request' && str(obj(one['nativeItemRef'])['nativeId']) === native) ?? null;
  }

  private tool(item: Json, shape: { name: string; tool: ToolKind; title: string; detail: string; path: string | null }, parent: string | null, at: number, given?: string): AgentEvent[] {
    const id = str(item['id']);
    const entry = shortId('c', id);
    const status = str(item['status']);
    const told = this.told.get(entry);
    const out: AgentEvent[] = [];
    const sig = JSON.stringify(shape);
    if (!told || told.sig !== sig) out.push({ type: 'tool', id: entry, name: shape.name, tool: shape.tool, title: shape.title, detail: shape.detail, path: shape.path, parent, at });
    const output = given ?? outputOf(item);
    const was = told?.output ?? '';
    const ended = ENDED_ITEM.has(status);
    if (!ended && output !== was && output.startsWith(was)) out.push({ type: 'tool-output', id: entry, text: output.slice(was.length) });
    const done = told?.done ?? false;
    if (ended && !done) out.push(this.toolDone(entry, item, output === '' ? null : output, at));
    this.told.set(entry, { entry, kind: 'tool', sig, output, done: done || ended });
    return out;
  }

  /** How a call ended. */
  private toolDone(entry: string, item: Json, output: string | null, at: number): AgentEvent {
    const status = str(item['status']);
    const exitCode = num(item['exitCode']);
    const failed = status === 'failed' || status === 'interrupted' || item['outputIndicatesFailure'] === true || (exitCode !== null && exitCode !== 0);
    return { type: 'tool-done', id: entry, status: status === 'declined' || status === 'cancelled' ? 'denied' : failed ? 'failed' : 'done', output, diff: diffOf(item), exitCode, at: timeOf(item['completedAt']) ?? at, ...(withheld(item) ? { left: true } : {}) };
  }

  /** An item T3 sent whole on request (`getTurnItem`): its call is told in full, now and whenever all is told again. */
  whole(item: unknown): AgentEvent[] {
    const sent = obj(item);
    const kept = this.items.get(str(sent['id']));
    if (!kept || !withheld(kept)) return [];
    const one: Json = { ...kept, ...sent, [WHOLE]: true };
    this.keepItem(one);
    const entry = shortId('c', str(sent['id']));
    if (!this.told.has(entry)) return [];
    return [...this.itemChanged(one), this.toolDone(entry, one, outputOf(one), timeOf(one['startedAt']) ?? 0)];
  }

  // ----- what waits for the user -----

  private requestChanged(request: Json): AgentEvent[] {
    const id = str(request['id']);
    const pending = str(request['status']) === 'pending';
    const shown = this.shownRequests.get(id);
    if (!pending) {
      if (shown === undefined) return [];
      this.shownRequests.delete(id);
      return [{ type: 'request-gone', id: shown }];
    }
    if (shown !== undefined) return [];
    const runId = str(request['runId']) || str([...this.items.values()].find((item) => str(item['requestId']) === id)?.['runId']);
    if (runId && this.runs.has(runId) && !this.turnsStarted.has(runId)) return [];
    const item = [...this.items.values()].find((one) => str(one['requestId']) === id) ?? null;
    const kind = str(request['kind']);
    const mozelId = shortId('q', id);
    const at = timeOf(request['createdAt']) ?? 0;
    if (kind === 'user_input') {
      // The questions are on the item: without it there is nothing to show yet (it follows at once).
      if (!item) return [];
      const questions: AgentQuestion[] = (Array.isArray(item['questions']) ? (item['questions'] as unknown[]).map(obj) : []).map((q) => ({
        id: fitsMozelId(str(q['id'])) ? str(q['id']) : shortId('a', str(q['id'])),
        header: str(q['header']),
        question: str(q['question']),
        options: (Array.isArray(q['options']) ? (q['options'] as unknown[]).map(obj) : []).map((option) => ({ label: str(option['label']), description: str(option['description']), ...(strOrNull(option['preview']) ? { preview: str(option['preview']) } : {}) })),
        multi: q['multiSelect'] === true,
        ...(q['allowCustomAnswer'] === false ? { custom: false } : {}),
        // As T3's panel: the agent's proposed answer in the field, and whether the question may stay unanswered.
        ...(typeof q['initialAnswer'] === 'string' && q['allowCustomAnswer'] !== false ? { initial: q['initialAnswer'] } : {}),
        ...(q['required'] === false ? { optional: true } : {}),
      }));
      this.shownRequests.set(id, mozelId);
      // T3 lets a question be dismissed unanswered when it would take a message instead (its `responseMode`).
      const dismissible = str(item['responseMode']) === 'message' || str(obj(request['responseCapability'])['type']) === 'message';
      const asked: AgentRequest = { id: mozelId, kind: 'question', entry: null, questions, at, ...(dismissible ? { dismissible: true } : {}) };
      return [{ type: 'request', request: asked }];
    }
    if (!item && kind !== 'auth_refresh') return [];
    if (kind === 'auth_refresh') return this.notice(id, 'warn', 'It needs to sign in again: do it in T3 Code');
    // The call it asks about: the item of the same tool call (the provider's id names both), else the last open one.
    const native = str(obj(item!['nativeItemRef'])['nativeId']);
    const target = [...this.items.values()].find((one) => one !== item && native !== '' && str(obj(one['nativeItemRef'])['nativeId']) === native) ?? null;
    const entry = target ? shortId('c', str(target['id'])) : null;
    // T3's Claude adapter asks for a web search or fetch as a "command": its call (a `web_search` item) shows which.
    const tool = target?.['type'] === 'web_search' ? 'web' : (REQUEST_TOOL[kind] ?? 'other');
    const prompt = str(item!['prompt']);
    const detail = target?.['type'] === 'command_execution' ? str(target['input']) : target?.['type'] === 'file_change' ? str(target['fileName']) : prompt;
    const options = Array.isArray(item!['options']) ? (item!['options'] as unknown[]).map(obj) : [];
    const choices: PermissionChoice[] = options.length > 0 ? options.flatMap((option) => (DECISION_CHOICE[str(option['decision'])] ? [{ id: DECISION_CHOICE[str(option['decision'])]!, label: str(option['label']), option: str(option['decision']), ...(strOrNull(option['warning']) ? { warning: str(option['warning']) } : {}) }] : [])) : DEFAULT_CHOICES;
    // T3's words for why it asks under full access (`fullAccessOverride`, its
    // `fullAccessOverrideExplanation`), and for a request its provider can no longer answer
    // (`responseCapability: not_resumable`).
    const override = str(item!['fullAccessOverride']);
    const why = override === 'ask_rule' ? T3_ASK_RULE : override === 'provider_check' ? T3_PROVIDER_CHECK : '';
    const stale = str(obj(request['responseCapability'])['type']) === 'not_resumable' ? T3_GONE : '';
    // The scopes the card offers are T3's accept decisions: once, for this session (`acceptForSession`), always
    // (`acceptAlways`), each only where the request's options have it. Decline and Cancel stay buttons (Cancel under
    // More). A request without options offers T3's DEFAULT_APPROVAL_OPTIONS (Approve, Always allow this session,
    // Decline, Cancel), never Always: T3's Claude adapter treats only accept and acceptForSession as allow, and on
    // `acceptAlways` tells Claude "User declined tool execution."
    const offered = options.length > 0 ? new Set(options.map((option) => str(option['decision']))) : new Set(['accept', 'acceptForSession']);
    const reach: ApprovalReach = {
      stops: [
        { id: 'once', label: 'Once', says: '' },
        ...(offered.has('acceptForSession') ? [{ id: 'conversation' as const, label: 'This session', says: 'T3 Code, this session' }] : []),
        ...(offered.has('acceptAlways') ? [{ id: 'everywhere' as const, label: 'Always', says: 'T3 Code, always' }] : []),
      ],
    };
    const title = target?.['type'] === 'file_change' ? (str(target['fileName']).split('/').pop() ?? prompt) : prompt || (target ? str(target['input']) : '') || 'Permission';
    const asked: AgentRequest = {
      id: mozelId,
      kind: 'permission',
      entry: entry && this.told.has(entry) ? entry : null,
      tool,
      name: tool === 'edit' ? 'Edit' : tool === 'command' ? 'Command' : tool === 'read' ? 'Read' : tool === 'web' ? 'Web' : str(item!['appName']) || 'Permission',
      title: oneLine(title, 200),
      detail,
      diff: target ? diffOf(target) ?? '' : '',
      choices,
      at,
      reach,
      ...(strOrNull(item!['reason']) ? { reason: str(item!['reason']) } : {}),
      ...(why ? { why } : {}),
      ...(stale ? { stale } : {}),
    };
    this.shownRequests.set(id, mozelId);
    return [{ type: 'request', request: asked }];
  }

  /** Whether T3 accepts text with a refusal (the request's `responseCapability.supportsFeedback`). */
  takesFeedback(requestId: string): boolean {
    return obj(this.requestOf(requestId)?.['responseCapability'])['supportsFeedback'] === true;
  }

  /** A plan waiting to be built, while the thread is in plan mode and no run is working: Mozel's plan card. */
  private planChanged(): AgentEvent[] {
    const plan = this.facts?.interactionMode === 'plan' && this.activeRun() === null ? this.pendingPlan() : null;
    const key = plan && plan.markdown.trim() !== '' ? plan.planId : null;
    if (key === this.planShown) return [];
    const out: AgentEvent[] = [];
    if (this.planShown !== null) out.push({ type: 'request-gone', id: shortId('plan', this.planShown) });
    this.planShown = key;
    if (plan && key) out.push({ type: 'request', request: { id: shortId('plan', key), kind: 'plan', entry: null, plan: plan.markdown, at: Date.now() } });
    return out;
  }
  /** The plan a Mozel plan card stands for. */
  planOf(requestId: string): string | null {
    return this.planShown !== null && shortId('plan', this.planShown) === requestId ? this.planShown : null;
  }
}

/** A provider thread that only holds a seat for the next run (T3 contracts' isQueuedProviderThreadPlaceholder). */
function queuedSeat(one: Json): boolean {
  return one['status'] === 'not_loaded' && (one['firstRunOrdinal'] ?? null) === null && (one['nativeThreadRef'] ?? null) === null && (one['providerSessionId'] ?? null) === null;
}

function byOrdinal(a: Json, b: Json): number {
  return (num(a['ordinal']) ?? 0) - (num(b['ordinal']) ?? 0) || (timeOf(a['startedAt']) ?? 0) - (timeOf(b['startedAt']) ?? 0);
}

function jsonWords(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2).slice(0, 20_000);
  } catch {
    return '';
  }
}

/** Tools by which an agent asks the user (T3 shows them as a call beside the request's own item). */
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ask_user_question', 'request_user_input']);

/** Questions from a call's input, else the request's item: an id (T3 keys answers by it, or by the text) and the text. */
function questionsOf(call: Json, request: Json | null): Array<{ id: string; question: string }> {
  const from = (list: unknown): Array<{ id: string; question: string }> => (Array.isArray(list) ? (list as unknown[]).map(obj) : []).map((q) => ({ id: str(q['id']) || str(q['question']), question: str(q['question']) || str(q['header']) })).filter((q) => q.question !== '');
  const own = from(obj(call['input'])['questions']);
  if (own.length > 0) return own;
  return request ? from(request['questions']) : [];
}

/** A text answer as T3 stores it: a string, a list of them (several chosen), or a record holding `answers`. */
function answerText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(answerText).filter(Boolean).join(', ');
  if (value && typeof value === 'object') return answerText((value as Json)['answers']);
  return '';
}

function outputOf(item: Json): string {
  const type = str(item['type']);
  if (type === 'command_execution') return str(item['output']);
  if (type === 'subagent') return str(item['result']) || str(item['progress']);
  if (type === 'dynamic_tool') return jsonWords(item['output']);
  // T3's result names its file `fileName` (with `line`, `column`, `preview`; contracts' `FileSearchResult`).
  if (type === 'file_search') return (Array.isArray(item['results']) ? (item['results'] as unknown[]).map(obj) : []).map((one) => { const file = str(one['fileName']) || str(one['path']) || str(one['file']); const line = typeof one['line'] === 'number' ? `:${one['line']}` : ''; return file ? `${file}${line}${str(one['preview']) ? `  ${oneLine(str(one['preview']), 120)}` : ''}` : ''; }).filter(Boolean).join('\n');
  if (type === 'web_search') return (Array.isArray(item['results']) ? (item['results'] as unknown[]).map(obj) : []).map((one) => [str(one['title']), str(one['url'])].filter(Boolean).join(' · ')).filter(Boolean).join('\n');
  return '';
}

/** A file change as a unified diff: T3's own when it sent one, else built from the before and after texts. */
function diffOf(item: Json): string | null {
  if (str(item['type']) !== 'file_change') return null;
  if (str(item['diffStr']) !== '') return str(item['diffStr']);
  if (typeof item['oldStr'] === 'string' || typeof item['newStr'] === 'string') return diffOfTexts(str(item['oldStr']), str(item['newStr']));
  const changes = Array.isArray(item['changes']) ? (item['changes'] as unknown[]).map(obj) : [];
  const parts = changes.map((change) => (str(change['diff']) !== '' ? str(change['diff']) : typeof change['oldStr'] === 'string' || typeof change['newStr'] === 'string' ? diffOfTexts(str(change['oldStr']), str(change['newStr'])) : '')).filter(Boolean);
  return parts.length > 0 ? parts.join('\n') : null;
}
