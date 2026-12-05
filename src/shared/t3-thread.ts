// A thread of T3 Code's as Mozel's conversation model (shared/agent.ts) sees it (docs/decisions/0014-t3-code.md).
//
// T3's server sends a thread's projection once (`subscribeThread`'s snapshot) and then one entity at a time: a run, a
// message, a turn item, a runtime request, a provider turn, the thread's own record; each event's payload IS the entity
// as it now stands. This file keeps those entities and turns each change into the events of Mozel's own model
// (`AgentEvent`), which the main process and the page apply with the one reducer, as they do for Mozel's own engine.
// No I/O: the shapes were read from recorded traffic (tests/fixtures/t3/) and T3 Code 0.1.11's contracts.

import { diffOfTexts, oneLine, type AgentAccess, type AgentEvent, type AgentQuestion, type AgentRequest, type AgentTodo, type PermissionChoice, type QueuedMessage, type ToolKind } from './agent.ts';
import type { ApprovalReach } from './approval-reach.ts';
import { fitsMozelId, shortId } from './t3-wire.ts';
import { FRAME_ID, FRAME_SCHEME } from './agent-hosts.ts';
import { shownWords } from './host-context.ts';
import { CLIP_KEPT_ELSEWHERE, clipsFromT3 } from './context-clip.ts';
import { cardLine, cardState, feedbackCard, linkCard, secretCard } from './t3-cards.ts';

/** An attachment's id as T3 makes them (contracts' ChatAttachmentId): what Mozel asks T3 for when it shows the picture. */
export const T3_ATTACHMENT_ID = /^[a-z0-9_-]{1,128}$/i;


/** The height T3 asked for a page it shows (`#<px>` after its link), kept within what a turn can hold. */
export function frameHeight(raw: unknown): string {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? `#${Math.round(Math.min(1200, Math.max(120, raw)))}` : '';
}

/**
 * A dynamic tool's output as T3's own client reads it (`compactDynamicToolOutput`'s readResult, packages/shared/src/
 * toolOutput.ts): JSON written as a string is read; an object is the answer, unless it carries `structuredContent`,
 * `content` or a command's printed output after "Command output:", which are read instead (in that order); of MCP's
 * content blocks the first whose text (or text's text) holds an object is the answer. Four levels deep at most.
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
/** Where T3's terminal tools put what the command printed (toolOutput.ts TERMINAL_OUTPUT_MARKER). */
const COMMAND_OUTPUT = '\nCommand output:\n';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const strOr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const ms = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

/** T3's runtime modes are Mozel's four leaves, one for one (T3 Code, Zeron and Paseo share them). */
export const ACCESS_OF_MODE: Record<string, AgentAccess> = { 'approval-required': 'supervised', 'auto-accept-edits': 'accept-edits', auto: 'auto', 'full-access': 'full' };
export const MODE_OF_ACCESS: Record<AgentAccess, string> = { supervised: 'approval-required', 'accept-edits': 'auto-accept-edits', auto: 'auto', full: 'full-access' };

const ACTIVE_RUN = new Set(['preparing', 'starting', 'running', 'waiting']);
const ENDED_RUN = new Set(['completed', 'interrupted', 'failed', 'cancelled', 'rolled_back']);
const ENDED_ITEM = new Set(['completed', 'failed', 'declined', 'cancelled', 'interrupted', 'expired']);

/** The decisions T3 offers for an approval, as Mozel's choices (the decision itself rides as the choice's option). */
const DECISION_CHOICE: Record<string, PermissionChoice['id']> = { accept: 'allow', acceptForSession: 'allow-session', acceptAlways: 'allow-session', decline: 'deny', cancel: 'deny' };
/** T3 Code's words for an approval asked under full access (its `fullAccessOverrideExplanation`) and one it cannot take. */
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

/** What a request's kind of T3 is about, as Mozel's kinds of tool. */
const REQUEST_TOOL: Record<string, ToolKind> = { command: 'command', 'file-read': 'read', 'file-change': 'edit', 'mcp-elicitation': 'mcp', permission: 'other', dynamic_tool_call: 'mcp' };

/** Usage of one provider turn, as T3 reports it at its end. */
interface TurnUsage {
  input: number;
  output: number;
  cached: number;
}

/** What Mozel has been told of one item, to tell only what changed. */
interface Told {
  entry: string;
  kind: 'text' | 'thinking' | 'tool' | 'notice' | 'user' | 'todos' | 'none';
  sig: string;
  output: string;
  done: boolean;
}

/** Facts about a thread beyond its conversation, for the bar and the head. */
export interface T3Facts {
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
  settled: number | null;
  snoozedUntil: number | null;
  lastVisitedAt: number | null;
  deletedAt: number | null;
  /** The thread this one was branched off (T3's fork from a run): its parent and the run; the branch's own projection begins empty. */
  forkedFrom: { threadId: string; runId: string } | null;
}

export function factsOf(raw: unknown): T3Facts {
  const thread = rec(raw);
  const selection = rec(thread['modelSelection']);
  return {
    title: str(thread['title']),
    projectId: str(thread['projectId']),
    providerInstanceId: str(thread['providerInstanceId']) || str(selection['instanceId']),
    model: strOr(selection['model']),
    options: Array.isArray(selection['options']) ? (selection['options'] as unknown[]).map(rec).map((one) => ({ id: str(one['id']), value: one['value'] })).filter((one) => one.id !== '') : [],
    runtimeMode: str(thread['runtimeMode']) || 'full-access',
    interactionMode: str(thread['interactionMode']) || 'default',
    branch: strOr(thread['branch']),
    worktreePath: strOr(thread['worktreePath']),
    archivedAt: ms(thread['archivedAt']),
    settled: thread['settledOverride'] === 'settled' ? (ms(thread['settledAt']) ?? 1) : null,
    snoozedUntil: ms(thread['snoozedUntil']),
    lastVisitedAt: ms(thread['lastVisitedAt']),
    deletedAt: ms(thread['deletedAt']),
    forkedFrom: rec(thread['forkedFrom'])['type'] === 'run' && str(rec(thread['forkedFrom'])['threadId']) !== '' && str(rec(thread['forkedFrom'])['runId']) !== '' ? { threadId: str(rec(thread['forkedFrom'])['threadId']), runId: str(rec(thread['forkedFrom'])['runId']) } : null,
  };
}

/** The effort among a model selection's options (Claude's `effort`, Codex's `reasoningEffort`). */
export const EFFORT_OPTIONS = ['effort', 'reasoningEffort'];
export function effortOf(options: ReadonlyArray<{ id: string; value: unknown }>): string | null {
  const found = options.find((one) => EFFORT_OPTIONS.includes(one.id));
  return typeof found?.value === 'string' ? found.value : null;
}

/**
 * One thread of T3's, kept as its entities, giving the events of Mozel's model for each change. `snapshot` begins it
 * (and begins it again after a reconnect); `take` follows each event of the stream. Both return the events to apply,
 * in order; the caller applies them to a thread made with `newThread`.
 */
export class T3Thread {
  private runs = new Map<string, Rec>();
  private items = new Map<string, Rec>();
  /** T3's plan records (`plan.updated`): whether a proposed plan still waits (`active`) or was built. */
  private plans = new Map<string, Rec>();
  /** T3's provider sessions and provider threads of this thread (whether it may move to another provider reads them). */
  private sessions = new Map<string, Rec>();
  private providerThreads = new Map<string, Rec>();
  private messages = new Map<string, Rec>();
  private requests = new Map<string, Rec>();
  private usage = new Map<string, TurnUsage>();
  private attempts = new Map<string, string>();
  private told = new Map<string, Told>();
  private turnsStarted = new Set<string>();
  private turnsEnded = new Set<string>();
  private shownRequests = new Map<string, string>();
  /** The cards shown for T3's items that only the user answers (a secret, a link, a report), by T3's item id: Mozel's id. */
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
  /** The last sequence of the stream that was taken: where a resubscription goes on from. */
  sequence = 0;
  /** The thread's record as T3 last sent it. */
  get thread(): T3Facts | null {
    return this.facts;
  }

  /** Turns a T3 run's id into the turn's id in Mozel, and back (for a stop or a steer). */
  turnOf(runId: string): string {
    return fitsMozelId(runId) ? runId : shortId('r', runId);
  }
  runOfTurn(turn: string): string | null {
    for (const id of this.runs.keys()) if (this.turnOf(id) === turn) return id;
    return null;
  }
  /** The run's own count among the thread's runs (T3 counts turns by it for a diff). */
  ordinalOfTurn(turn: string): number | null {
    const run = this.runOfTurn(turn);
    return run ? num(this.runs.get(run)?.['ordinal']) : null;
  }
  /** T3's id of a request shown in Mozel under `requestId`. */
  requestOf(requestId: string): Rec | null {
    for (const [id, mozelId] of this.shownRequests) if (mozelId === requestId) return this.requests.get(id) ?? null;
    return null;
  }
  /** T3's item of a card Mozel shows under `requestId` (a secret, a link, a report), while it waits. */
  cardOf(requestId: string): Rec | null {
    for (const [id, mozelId] of this.shownCards) if (mozelId === requestId) return this.items.get(id) ?? null;
    return null;
  }
  /** The questions of a question request as T3 sent them (on its item). */
  private questionsOf(requestId: string): Rec[] {
    const request = this.requestOf(requestId);
    const item = request ? [...this.items.values()].find((one) => str(one['requestId']) === str(request['id'])) : undefined;
    return Array.isArray(item?.['questions']) ? (item['questions'] as unknown[]).map(rec) : [];
  }
  /** T3's id of a question Mozel names (its own, or the short name of a long one). */
  questionIdOf(requestId: string, questionId: string): string {
    return str(this.questionsOf(requestId).find((q) => str(q['id']) === questionId || shortId('a', str(q['id'])) === questionId)?.['id']) || questionId;
  }
  /** What T3 is answered with for an option the user pressed: its value where it gave one, else its label. */
  optionValue(requestId: string, questionId: string, label: string): string {
    const question = this.questionsOf(requestId).find((q) => str(q['id']) === questionId || shortId('a', str(q['id'])) === questionId);
    const option = (Array.isArray(question?.['options']) ? (question['options'] as unknown[]).map(rec) : []).find((one) => str(one['label']) === label);
    return option && typeof option['value'] === 'string' ? option['value'] : label;
  }
  /** The run that is at work now, where one is (the one to stop or steer into). */
  /**
   * Its sub-agents at work now: each `subagent` item that has not ended, with its child thread (T3's own id) where the
   * item names it, and its title. T3 runs a provider's sub-agent on its parent's run, so the child's own line in the
   * shell does not say it works, and Claude's items name no child (`exposesSubagentThreadIds: false`): the title is
   * what ties them then.
   */
  subagentsAtWork(): Array<{ child: string | null; title: string }> {
    const out: Array<{ child: string | null; title: string }> = [];
    for (const item of this.items.values()) {
      if (str(item['type']) !== 'subagent' || ENDED_ITEM.has(str(item['status']))) continue;
      out.push({ child: str(item['childThreadId']) || null, title: str(item['title']) });
    }
    return out;
  }

  /**
   * Whether the thread may move to another provider (T3's `threadSupportsProviderHandoff`, client-runtime
   * threadWorkflows.ts, read line by line): the capability of the session the thread runs on; with none, not while a run
   * is at work, yes for a thread with no runs or one imported, else only while its active provider thread is of the
   * provider it names. False before the thread's projection came (T3's own: no projection, no switch).
   */
  providerHandoff(): boolean {
    if (!this.thread0) return false;
    const thread = rec(this.thread0);
    const runs = [...this.runs.values()].sort((a, b) => (num(a['ordinal']) ?? 0) - (num(b['ordinal']) ?? 0));
    const active = runs.filter((run) => ACTIVE_RUN.has(str(run['status']))).at(-1) ?? null;
    const providerThreadId = strOr(active?.['providerThreadId']) ?? strOr(thread['activeProviderThreadId']);
    const providerThreads = [...this.providerThreads.values()];
    const activeProviderThread = providerThreadId === null ? null : (providerThreads.find((one) => str(one['id']) === providerThreadId) ?? null);
    const attached = activeProviderThread ?? providerThreads.find((one) => str(one['appThreadId']) === str(thread['id']) && strOr(one['providerSessionId']) !== null) ?? null;
    const sessionId = strOr(attached?.['providerSessionId']);
    const session = sessionId !== null ? (this.sessions.get(sessionId) ?? null) : ([...this.sessions.values()].filter((one) => str(one['status']) !== 'stopped' && str(one['status']) !== 'error').at(-1) ?? null);
    if (session !== null) return rec(rec(session['capabilities'])['sessions'])['supportsProviderSwitchingViaHandoff'] === true;
    if (active !== null) return false;
    if (thread['historyOrigin'] === 'v1_import' || this.runs.size === 0) return true;
    // A stopped session that was detached is gone from the projection: T3 hands off from the saved history then.
    const instanceId = str(rec(thread['modelSelection'])['instanceId']);
    return providerThreads.some((one) => str(one['id']) === str(thread['activeProviderThreadId']) && str(one['appThreadId']) === str(thread['id']) && str(one['providerInstanceId']) === instanceId);
  }

  /**
   * The run at work that did not stop when asked (T3's `run_interrupt_request` with `unresponsiveAt`), or null: what a
   * second Stop forces to stop (T3's Force stop, `orchestration.forceStopThread`).
   */
  unresponsiveRun(): string | null {
    const active = this.activeRun();
    if (!active) return null;
    for (const item of this.items.values()) if (str(item['type']) === 'run_interrupt_request' && item['unresponsiveAt'] && str(item['runId']) === active) return active;
    return null;
  }

  activeRun(): string | null {
    let best: Rec | null = null;
    for (const run of this.runs.values()) if (ACTIVE_RUN.has(str(run['status'])) && (!best || (num(run['ordinal']) ?? 0) > (num(best['ordinal']) ?? 0))) best = run;
    return best ? str(best['id']) : null;
  }
  /** The runs that wait their turn, in T3's order: Mozel's queued messages. */
  queuedRuns(): Rec[] {
    return [...this.runs.values()].filter((run) => str(run['status']) === 'queued').sort((a, b) => (num(a['queuePosition']) ?? num(a['ordinal']) ?? 0) - (num(b['queuePosition']) ?? num(b['ordinal']) ?? 0));
  }
  /** The proposed plan that waits for the word to build it, where one does: its id and markdown. */
  pendingPlan(): { planId: string; markdown: string } | null {
    const plans = [...this.items.values()].filter((item) => item['type'] === 'proposed_plan' && str(item['status']) !== 'running').sort((a, b) => (num(a['ordinal']) ?? 0) - (num(b['ordinal']) ?? 0));
    const last = plans.at(-1);
    if (!last) return null;
    // Built or replaced (T3's plan record says so: `completed`, `superseded`), it waits no more. Without a record, a plan
    // waits only while the run that proposed it is the thread's last (a later run built it, or went past it).
    const record = this.plans.get(str(last['planId']));
    if (record && str(record['status']) !== 'active' && str(record['status']) !== 'draft') return null;
    if (!record) {
      const latest = [...this.runs.values()].sort((a, b) => (num(b['ordinal']) ?? 0) - (num(a['ordinal']) ?? 0))[0];
      if (latest && str(latest['id']) !== str(last['runId'])) return null;
    }
    return { planId: str(last['planId']), markdown: str(last['markdown']) };
  }
  /** The files the checkpoint of a turn names (T3's summary: path, kind, lines added and removed). */
  turnFiles(turn: string): Array<{ path: string; kind: string; additions: number; deletions: number }> {
    const run = this.runOfTurn(turn);
    const out: Array<{ path: string; kind: string; additions: number; deletions: number }> = [];
    for (const item of this.items.values()) {
      if (item['type'] !== 'checkpoint' || str(item['runId']) !== run) continue;
      for (const file of Array.isArray(item['files']) ? (item['files'] as unknown[]).map(rec) : []) out.push({ path: str(file['path']), kind: str(file['kind']), additions: num(file['additions']) ?? 0, deletions: num(file['deletions']) ?? 0 });
    }
    return out;
  }
  checkpointOf(turn: string): { checkpointId: string; scopeId: string } | null {
    const run = this.runOfTurn(turn);
    for (const item of this.items.values()) if (item['type'] === 'checkpoint' && str(item['runId']) === run) return { checkpointId: str(item['checkpointId']), scopeId: str(item['scopeId']) };
    return null;
  }
  /** A command's item whose output T3 withheld on the wire (`outputOmitted`): asked for with `getTurnItem`. */
  omittedOutputs(): string[] {
    return [...this.items.values()].filter((item) => item['type'] === 'command_execution' && item['outputOmitted'] === true && ENDED_ITEM.has(str(item['status'])) && !str(item['id']).includes('workspace-preparation')).map((item) => str(item['id']));
  }

  /** The whole thread from a snapshot's projection: everything Mozel was told before is forgotten. */
  snapshot(projection: unknown, sequence: number): AgentEvent[] {
    const p = rec(projection);
    this.runs.clear();
    this.items.clear();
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
    const list = (key: string): Rec[] => (Array.isArray(p[key]) ? (p[key] as unknown[]).map(rec) : []);
    for (const attempt of list('attempts')) this.attempts.set(str(attempt['id']), str(attempt['runId']));
    for (const run of list('runs')) this.runs.set(str(run['id']), run);
    for (const message of list('messages')) this.messages.set(str(message['id']), message);
    // A bounded snapshot sends its rows as projected items (`{position, item}`); a whole one sends the items themselves.
    for (const raw of list('turnItems')) {
      const item = raw['item'] && typeof raw['item'] === 'object' ? rec(raw['item']) : raw;
      if (str(item['id'])) this.items.set(str(item['id']), item);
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
    return this.replay();
  }

  private thread0: unknown = null;

  /**
   * Older items of a thread opened in a bounded window (T3's history pages, `{position, item}` each): kept with the
   * rest, and the whole thread is told again from the start.
   */
  addHistory(rows: unknown[]): AgentEvent[] {
    for (const raw of rows) {
      const row = rec(raw);
      const item = row['item'] && typeof row['item'] === 'object' ? rec(row['item']) : row;
      if (str(item['id']) && !this.items.has(str(item['id']))) this.items.set(str(item['id']), item);
      if (str(item['id']) && typeof row['visibility'] === 'string' && row['visibility'] !== 'local') this.inheritedItems.add(str(item['id']));
    }
    return this.replay();
  }

  /** Everything kept, told from the start (after a snapshot or more history): what Mozel was told before is forgotten. */
  private replay(): AgentEvent[] {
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
    // An item whose run the projection left out (a bounded window, a page of history) still belongs to a turn: one that ended.
    for (const item of this.items.values()) {
      const runId = str(item['runId']);
      if (runId && !this.runs.has(runId)) this.runs.set(runId, { id: runId, status: 'completed', ordinal: Math.floor((num(item['ordinal']) ?? 0) / 1_000_000), requestedAt: item['startedAt'], startedAt: item['startedAt'], completedAt: item['completedAt'] ?? item['updatedAt'] });
    }
    const out: AgentEvent[] = [];
    if (this.thread0) out.push(...this.threadChanged(this.thread0));
    // Every run in its order, with what was said and done in it, then what still waits.
    const runs = [...this.runs.values()].sort((a, b) => (num(a['ordinal']) ?? 0) - (num(b['ordinal']) ?? 0));
    const loose = [...this.items.values()].filter((item) => !this.runs.has(str(item['runId']))).sort(byOrdinal);
    // History T3 took in from the agent's own program (its AgentSessionImporter: run-less messages and items, the thread's
    // `historyOrigin: v1_import`) has no runs: each of the user's messages begins a turn of its own, ended as it was, so
    // that it reads as the conversation it was. What stands before the first of them stays loose.
    let open: { at: number } | null = null;
    const closeHistory = (): void => {
      if (open) out.push({ type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: open.at });
      open = null;
    };
    for (const item of loose) {
      const at = ms(item['completedAt']) ?? ms(item['startedAt']) ?? 0;
      if (item['type'] === 'user_message' && str(item['runId']) === '') {
        closeHistory();
        out.push({ type: 'turn-started', turn: this.turnOf(`history:${str(item['id'])}`), at: ms(item['startedAt']) ?? 0, before: null });
        open = { at };
      }
      out.push(...this.itemChanged(item));
      if (open) open = { at: Math.max(open.at, at) };
    }
    closeHistory();
    for (const run of runs) out.push(...this.runChanged(run, true));
    out.push(...this.queueChanged());
    for (const request of this.requests.values()) out.push(...this.requestChanged(request));
    out.push(...this.planChanged());
    return out;
  }

  /** One item of the stream (`{kind: 'event', sequence, event}`); a snapshot item goes to `snapshot`. */
  take(value: unknown): AgentEvent[] {
    const item = rec(value);
    const sequence = num(item['sequence']);
    if (sequence !== null) {
      // An event Mozel has had already (a resubscription from an earlier point) changes nothing.
      if (sequence <= this.sequence) return [];
      this.sequence = sequence;
    }
    if (item['kind'] !== 'event') return [];
    const event = rec(item['event']);
    const payload = rec(event['payload']);
    const type = str(event['type']);
    switch (type) {
      case 'thread.created':
      case 'thread.metadata-updated':
      case 'thread.updated':
        return [...this.threadChanged(payload), ...this.planChanged()];
      // Another provider took the thread over (T3's `thread.provider-switched`): the thread's record, with its new provider.
      case 'thread.provider-switched':
        return [...this.threadChanged(this.thread0 ? { ...rec(this.thread0), ...payload } : payload), ...this.planChanged()];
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
        this.items.set(str(payload['id']), payload);
        return [...this.itemChanged(payload), ...this.planChanged()];
      case 'runtime-request.updated':
        this.requests.set(str(payload['id']), payload);
        return this.requestChanged(payload);
      case 'provider-turn.updated':
        return this.keepUsage(payload, strOr(event['runId']));
      case 'provider-session.attached':
      case 'provider-session.updated':
        if (str(payload['id'])) this.sessions.set(str(payload['id']), payload);
        return this.modelSaid(strOr(payload['model']));
      case 'provider-session.detached':
        this.sessions.delete(str(payload['providerSessionId']));
        return [];
      case 'provider-thread.updated':
        if (str(payload['id'])) this.providerThreads.set(str(payload['id']), payload);
        // T3's own reducer (orchestrationV2Projection.ts): a provider thread of this thread that is not a queued seat
        // (contracts' isQueuedProviderThreadPlaceholder) becomes its active one; `providerHandoff` reads that.
        if (this.thread0 && str(payload['id']) && str(payload['appThreadId']) === str(rec(this.thread0)['id']) && !queuedSeat(payload)) this.thread0 = { ...rec(this.thread0), activeProviderThreadId: str(payload['id']) };
        return [];
      default:
        // One field of the thread's record changed (`thread.interaction-mode-updated`, `thread.runtime-mode-updated`,
        // `thread.model-selection-updated`, …): the record as it stands with the field.
        if (type.startsWith('thread.') && type.endsWith('-updated') && this.thread0) return [...this.threadChanged({ ...rec(this.thread0), ...payload }), ...this.planChanged()];
        return [];
    }
  }

  // ----- the thread's own record -------------------------------------------------------------------

  private threadChanged(raw: unknown): AgentEvent[] {
    const next = factsOf(raw);
    const before = this.facts;
    this.facts = next;
    // What a later replay begins with: the record as it stands now.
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
    if (!before || before.settled !== next.settled) out.push({ type: 'settled', at: next.settled });
    if (!before || before.snoozedUntil !== next.snoozedUntil) out.push({ type: 'snooze', until: next.snoozedUntil !== null && next.snoozedUntil > 0 ? next.snoozedUntil : null });
    return out;
  }

  private visited(type: string, payload: Rec): AgentEvent[] {
    if (type === 'thread.marked-unread') return [{ type: 'unseen' }];
    const at = ms(payload['lastVisitedAt']) ?? ms(payload['visitedAt']);
    if (at === null || !this.facts) return [{ type: 'seen' }];
    this.facts = { ...this.facts, lastVisitedAt: at };
    return [{ type: 'seen' }];
  }

  /** After a snapshot: what ended after the last visit is unread, as T3's own clients show it. */
  unseenAfterSnapshot(): boolean {
    const visited = this.facts?.lastVisitedAt ?? null;
    let last: number | null = null;
    for (const run of this.runs.values()) {
      const ended = ms(run['completedAt']);
      if (ended !== null && (last === null || ended > last)) last = ended;
    }
    return last !== null && (visited === null || last > visited);
  }

  private modelSaid(model: string | null): AgentEvent[] {
    if (!model || model === this.modelTold) return [];
    this.modelTold = model;
    return [{ type: 'session', sessionRef: null, model }];
  }

  // ----- runs: Mozel's turns ---------------------------------------------------------------------

  private runChanged(run: Rec, replay: boolean): AgentEvent[] {
    const id = str(run['id']);
    const status = str(run['status']);
    const turn = this.turnOf(id);
    const out: AgentEvent[] = [];
    if (status === 'queued') return out;
    const begun = ACTIVE_RUN.has(status) || ENDED_RUN.has(status);
    // A run that ended before it began (a queued message taken back) was never a turn.
    if (!begun || (ENDED_RUN.has(status) && !this.turnsStarted.has(id) && ms(run['startedAt']) === null && !this.hasItems(id))) return out;
    if (!this.turnsStarted.has(id)) {
      // One turn at a time in Mozel: a turn that is still open when the next begins is ended as T3 last said it.
      for (const other of this.turnsStarted) if (!this.turnsEnded.has(other) && other !== id) out.push(...this.endRun(this.runs.get(other) ?? { id: other, status: 'completed' }));
      this.turnsStarted.add(id);
      out.push({ type: 'turn-started', turn, at: ms(run['requestedAt']) ?? ms(run['startedAt']) ?? 0, before: null });
      const model = strOr(rec(run['modelSelection'])['model']);
      if (model) out.push(...this.modelSaid(model));
      // What was said and done in it so far, in its order (a replay, or items that came before the run did).
      const items = [...this.items.values()].filter((item) => str(item['runId']) === id).sort(byOrdinal);
      const userId = str(run['userMessageId']);
      if (userId && !items.some((item) => item['type'] === 'user_message' && str(item['messageId']) === userId)) {
        const message = this.messages.get(userId);
        if (message) out.push(...this.userSaid(userId, this.userText(str(message['text']), userId, message), ms(message['createdAt']) ?? 0, message));
      }
      for (const item of items) out.push(...this.itemChanged(item));
      if (replay) for (const message of this.messages.values()) if (str(message['runId']) === id && message['role'] === 'assistant') out.push(...this.messageChanged(message));
    }
    if (ENDED_RUN.has(status) && !this.turnsEnded.has(id)) out.push(...this.endRun(run));
    return out;
  }

  private hasItems(runId: string): boolean {
    for (const item of this.items.values()) if (str(item['runId']) === runId && item['type'] !== 'user_message') return true;
    return false;
  }

  private endRun(run: Rec): AgentEvent[] {
    const id = str(run['id']);
    this.turnsEnded.add(id);
    const status = str(run['status']);
    const ended: 'completed' | 'interrupted' | 'failed' = status === 'failed' ? 'failed' : status === 'completed' ? 'completed' : 'interrupted';
    const usage = this.usage.get(id) ?? null;
    // What went wrong, in T3's words: the run's last error item.
    let error: string | null = null;
    if (ended === 'failed') {
      const failures = [...this.items.values()].filter((item) => str(item['runId']) === id && item['type'] === 'error').sort(byOrdinal);
      error = failures.length > 0 ? str(rec(failures.at(-1)!['failure'])['message']) || 'The run failed' : 'The run failed';
    }
    const out: AgentEvent[] = [{ type: 'turn-ended', status: ended, error, usage, cost: null, at: ms(run['completedAt']) ?? 0 }];
    const files = this.turnFiles(this.turnOf(id));
    if (files.length > 0) out.push({ type: 'checkpoint', turn: this.turnOf(id), after: null, files: files.length });
    return out;
  }

  private queueChanged(): AgentEvent[] {
    const queue: QueuedMessage[] = this.queuedRuns().map((run) => {
      const message = this.messages.get(str(run['userMessageId']));
      const item = [...this.items.values()].find((one) => one['type'] === 'user_message' && str(one['runId']) === str(run['id']));
      return { id: this.turnOf(str(run['id'])), text: this.userText(message ? str(message['text']) : item ? str(item['text']) : '', str(run['userMessageId']), message ?? item ?? {}), images: [] };
    });
    const sig = JSON.stringify(queue);
    if (sig === this.queueSig) return [];
    this.queueSig = sig;
    return [{ type: 'queue', queue }];
  }

  private keepUsage(turn: Rec, runId: string | null): AgentEvent[] {
    const run = runId ?? this.attempts.get(str(turn['runAttemptId'])) ?? null;
    const out: AgentEvent[] = [];
    const total = rec(turn['turnTokenUsage']);
    if (run && Object.keys(total).length > 0) {
      const input = num(total['inputTokens']) ?? 0;
      this.usage.set(run, { input, output: num(total['outputTokens']) ?? 0, cached: num(total['cachedInputTokens']) ?? 0 });
    }
    const live = rec(turn['tokenUsage']);
    const used = num(live['usedTokens']);
    const window = num(live['maxTokens']);
    if (used !== null && window !== null && window > 0) {
      const sig = `${used}/${window}`;
      if (sig !== this.contextSig) {
        this.contextSig = sig;
        out.push({ type: 'context', used, window });
      }
    }
    if (strOr(turn['model'])) out.push(...this.modelSaid(strOr(turn['model'])));
    return out;
  }

  // ----- messages and items ------------------------------------------------------------------

  /** A message's text: the item's own, or its message's where T3 left it out of the item (`textOmitted`). */
  private textOf(item: Rec): string {
    const own = str(item['text']);
    if (own !== '' || !item['textOmitted']) return own;
    return str(this.messages.get(str(item['messageId']))?.['text']);
  }

  private ready(runId: string): boolean {
    // An item of a run Mozel has not begun yet waits for it (the run says when it begins); one of no run is shown.
    return runId === '' || !this.runs.has(runId) ? runId === '' : this.turnsStarted.has(runId);
  }

  private messageChanged(message: Rec): AgentEvent[] {
    const id = str(message['id']);
    this.messages.set(id, message);
    const runId = str(message['runId']);
    if (!this.ready(runId)) {
      // A message of a run that waits its turn is a queued message.
      return this.runs.has(runId) && str(this.runs.get(runId)!['status']) === 'queued' ? this.queueChanged() : [];
    }
    if (message['role'] === 'user') return this.userSaid(id, this.userText(str(message['text']), id, message), ms(message['createdAt']) ?? 0, message);
    if (message['role'] !== 'assistant') return [];
    return this.said(shortId('m', id), str(message['text']), message['streaming'] !== true);
  }

  /**
   * A user message's words as the bubble shows them: the chips a page or a board handed the field (`mozel-clip` links)
   * become their blocks again from the records T3 keeps with the message (shared/context-clip.ts),
   * then Mozel's other context links come out (`shownWords`).
   */
  private userText(text: string, messageId: string, record: Rec): string {
    const context = this.messages.get(messageId)?.['context'] ?? record['context'];
    return shownWords(clipsFromT3(text, context));
  }

  private userSaid(messageId: string, text: string, at: number, record: Rec): AgentEvent[] {
    const entry = shortId('u', messageId);
    // Who wrote it and how it went in, as T3's own client reads them (its client-runtime `resolveUserMessagePresentation`):
    // the message record says who made it, the item says the schedule and the intent. Either may come first, so both are
    // looked at each time, and a change (the item after the message) is told again.
    const message = this.messages.get(messageId) ?? record;
    const item = [...this.items.values()].find((one) => one['type'] === 'user_message' && str(one['messageId']) === messageId) ?? record;
    const sender: 'agent' | 'automation' | 't3code' | null = str(item['scheduledTaskId']) !== '' ? 'automation' : str(message['createdBy']) === 'agent' ? (str(message['creationSource']) === 'server' ? 't3code' : 'agent') : null;
    // The provider woke its own agent (Claude Code's `task_notification`: a background command or agent ended, T3's
    // `agent:provider` message): not words of a person's or another agent's, so a quiet line where the turn begins.
    const woke = sender === 'agent' && str(message['creationSource']) === 'provider';
    const intent = str(item['inputIntent']);
    const steer = intent === 'steer' || intent === 'promoted_queued_to_steer';
    const told = this.told.get(entry);
    const sig = `${woke ? 'woke' : (sender ?? '')}|${steer ? 'steer' : ''}`;
    // Told first from a record without the chips' contents (an item before its message): told again once they come.
    const fuller = told !== undefined && told.sig.includes(CLIP_KEPT_ELSEWHERE) && !text.includes(CLIP_KEPT_ELSEWHERE);
    if (told && told.output === sig && !fuller) return [];
    const attachments = Array.isArray(record['attachments']) ? (record['attachments'] as unknown[]).map(rec) : [];
    // Pictures that came with it are shown (main asks T3 for each when the page draws it, and keeps no copy); other
    // files are named (the bytes stay with T3).
    const pictures = attachments.filter((one) => str(one['type']) === 'image' && T3_ATTACHMENT_ID.test(str(one['id']))).map((one) => str(one['id']));
    const named = attachments.filter((one) => !pictures.includes(str(one['id']))).map((one) => str(one['name']) || str(one['fileName'])).filter((name) => name !== '');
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

  private itemChanged(item: Rec): AgentEvent[] {
    const runId = str(item['runId']);
    if (!this.ready(runId)) return [];
    const type = str(item['type']);
    const id = str(item['id']);
    const status = str(item['status']);
    const ended = ENDED_ITEM.has(status);
    const parent = this.parentOf(item);
    const at = ms(item['startedAt']) ?? 0;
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
        const steps = Array.isArray(item['steps']) ? (item['steps'] as unknown[]).map(rec) : [];
        const todos: AgentTodo[] = steps.map((step) => ({ text: str(step['text']), status: step['status'] === 'completed' ? 'done' : step['status'] === 'running' ? 'active' : 'pending' }));
        const sig = JSON.stringify(todos);
        const told = this.told.get(id);
        if (told?.sig === sig) return [];
        this.told.set(id, { entry: id, kind: 'todos', sig, output: '', done: true });
        // In the flow of the turn as one of its calls, as T3 shows it: how far it
        // stands and what is under way in its title, the whole list when opened.
        const done = todos.filter((todo) => todo.status === 'done').length;
        const active = todos.find((todo) => todo.status === 'active') ?? todos.find((todo) => todo.status === 'pending');
        const lines = todos.map((todo) => `${todo.status === 'done' ? '[x]' : todo.status === 'active' ? '[>]' : '[ ]'} ${todo.text}`).join('\n');
        return [{ type: 'todos', todos }, ...this.tool(item, { name: 'Todo list', tool: 'todo', title: `${done} of ${todos.length}${active ? ` · ${active.text}` : ''}`, detail: lines, path: null }, parent, at)];
      }
      case 'command_execution': {
        const input = str(item['input']);
        // T3 readying the thread's folder (a worktree, its setup): said only when it failed.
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
        // A question the agent asks (Claude's AskUserQuestion): its row says what was asked and, once answered, what the
        // user chose (T3's work row with the answer after the question), from the request's own item of the same call.
        if (QUESTION_TOOLS.has(name)) return this.questionRow(item, parent, at);
        const data = toolData(item['output']);
        const done = ENDED_ITEM.has(str(item['status']));
        // Words the agent shows the user on the way (T3's send_to_user): said as words, not as a call (T3's sent-message row).
        if (name.endsWith('send_to_user') && typeof data['sentMessage'] === 'string' && data['sentMessage'].trim() !== '') return this.said(shortId('m', id), data['sentMessage'], done);
        // A page the agent made and showed (T3's html_render): its title and a link that opens it as a page beside.
        const page = rec(data['htmlRender']);
        if (name.endsWith('html_render') && FRAME_ID.test(str(page['attachmentId']))) {
          const title = str(page['title']) || str(rec(item['input'])['title']) || 'A page';
          return this.said(shortId('m', id), `**${title.replace(/[*_`[\]]/g, '')}**\n\n[Open in Mozel](${FRAME_SCHEME}${str(page['attachmentId'])}${frameHeight(page['height'])})`, true);
        }
        const out = this.tool(item, { name, tool: name.startsWith('mcp') ? 'mcp' : 'other', title: str(item['title']) || name, detail: jsonWords(item['input']), path: strOr(item['viewedImagePath']) }, parent, at);
        // A picture it looked at or made: drawn in the conversation (T3's viewed-images strip), not only named.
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
        // Answered: the answer goes on the row of the call that asked (or on a row of its own where no call asked).
        if (type === 'user_input_request' && item['questionAnswer']) {
          const asker = this.askerOf(item);
          out.push(...(asker ? this.questionRow(asker, this.parentOf(asker), ms(asker['startedAt']) ?? at) : this.questionRow(item, parent, at)));
        }
        return out;
      }
      case 'error': {
        const failure = rec(item['failure']);
        const retry = rec(item['retry']);
        const attempt = num(retry['attempt']);
        const words = `${str(failure['message']) || 'The provider failed'}${attempt !== null ? ` (trying again, ${attempt}${num(retry['maxAttempts']) !== null ? ` of ${String(retry['maxAttempts'])}` : ''})` : ''}`;
        return this.notice(id, attempt !== null ? 'warn' : 'error', words);
      }
      case 'system_notice':
        return this.notice(id, item['level'] === 'error' ? 'error' : item['level'] === 'warning' || item['level'] === 'warn' ? 'warn' : 'info', str(item['message']));
      // T3's notification (a background task, a command, a monitor or a delegated task that finished or changed) says
      // itself in `summary` and `detail` (contracts/orchestrationV2.ts): read there, not in `message` (which would
      // draw every one as the empty words "A notification"). With no words it is no row.
      case 'notification': {
        const outcome = str(item['outcome']);
        const words = [str(item['summary']) || str(item['message']) || str(item['title']), str(item['detail'])].filter((one) => one.trim() !== '').join(' · ');
        return this.notice(id, outcome === 'failed' ? 'warn' : 'info', oneLine(words, 280));
      }
      case 'compaction': {
        const before = num(item['beforeTokenCount']);
        const after = num(item['afterTokenCount']);
        // What it was compacted to, where T3 has it (its own divider shows the summary behind a press): its first lines.
        const summary = oneLine(str(item['summary']), 280);
        return this.notice(id, 'info', `The context was compacted${before !== null && after !== null ? ` (${before} to ${after} tokens)` : ''}${summary ? `: ${summary}` : ''}`);
      }
      // A stop asked is said once, by its result; the request only when the provider did not confirm it in time.
      case 'run_interrupt_request':
        return item['unresponsiveAt'] ? this.notice(id, 'warn', 'It has not stopped yet: press Stop again to force it to stop') : [];
      case 'run_interrupt_result':
        // T3's own divider for it ("Run interrupted · Stopped by user"), one thin line, not a box.
        return this.notice(id, 'info', `Run interrupted · ${str(item['message']) || 'Stopped by user'}`, true);
      case 'handoff':
        return this.notice(id, 'info', `Handed to ${str(item['toModel']) || str(item['toProviderInstanceId']) || 'another agent'}`);
      case 'fork':
        return this.notice(id, 'info', 'Branched into another thread');
      case 'thread_created':
        return this.notice(id, 'info', `Started another thread on ${str(item['targetModel']) || 'another agent'}`);
      // What only the user answers (a secret, a link, a report): a card of its own while it waits, answered through T3's
      // own calls (main/t3/link.ts); once answered, here or in T3, the card goes and a line says how it ended.
      case 'secret_request':
      case 'link_request':
      case 'feedback_request':
        return this.cardChanged(item, id);
      default:
        return [];
    }
  }

  /** A secret, link or report card: shown while it waits here, taken away when it is answered, its ending as a line. */
  private cardChanged(item: Rec, id: string): AgentEvent[] {
    const state = cardState(item, this.inheritedItems.has(id));
    const shown = this.shownCards.get(id);
    if (state.kind === 'pending') {
      if (shown !== undefined) return [];
      const mozelId = shortId('h', id);
      const at = ms(item['startedAt']) ?? ms(item['updatedAt']) ?? 0;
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
    // The line under the turn: T3's own row for it (what was asked, how it ended); said again where it changes.
    const entry = shortId('n', id);
    const text = cardLine(item, state);
    const told = this.told.get(entry);
    if (told?.sig === text) return out;
    this.told.set(entry, { entry, kind: 'notice', sig: text, output: '', done: true });
    out.push({ type: 'notice', id: entry, level: 'info', text });
    return out;
  }

  private parentOf(item: Rec): string | null {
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

  /**
   * The row of a question the agent asked: the questions as its title, and once the user answered, the answer as its
   * output (shown after the question) and each question with its answer as its detail. `call` is the item the row is
   * (the provider's call, else the request's own item); the questions come from the call's input or the request's item.
   */
  private questionRow(call: Rec, parent: string | null, at: number): AgentEvent[] {
    const request = str(call['type']) === 'user_input_request' ? call : this.requestItemOf(call);
    const asked = questionsOf(call, request);
    const answer = request ? rec(request['questionAnswer']) : {};
    const given = rec(answer['answers']);
    const texts = rec(answer['questionTextById']);
    const pairs = asked.length > 0 ? asked.map((q) => ({ q: q.question, a: answerText(given[q.id] ?? given[q.question]) })) : Object.keys(given).map((key) => ({ q: str(texts[key]) || key, a: answerText(given[key]) }));
    const answered = pairs.filter((one) => one.a !== '');
    const title = oneLine(pairs.map((one) => one.q).filter(Boolean).join(' · '), 200) || 'A question';
    const detail = pairs.length > 1 && answered.length > 0 ? pairs.map((one) => `${one.q}\n→ ${one.a || '(no answer)'}`).join('\n\n') : '';
    const output = answered.map((one) => one.a).join(' · ');
    return this.tool(call, { name: str(call['toolName']) || 'Question', tool: 'question', title, detail, path: null }, parent, at, output);
  }

  /** The provider's call that a question request belongs to (the same native id), if T3 shows one. */
  private askerOf(request: Rec): Rec | null {
    const native = str(rec(request['nativeItemRef'])['nativeId']);
    if (native === '') return null;
    return [...this.items.values()].find((one) => str(one['type']) === 'dynamic_tool' && QUESTION_TOOLS.has(str(one['toolName'])) && str(rec(one['nativeItemRef'])['nativeId']) === native) ?? null;
  }

  /** The question request's item of a provider's call (the same native id), if T3 has made it. */
  private requestItemOf(call: Rec): Rec | null {
    const native = str(rec(call['nativeItemRef'])['nativeId']);
    if (native === '') return null;
    return [...this.items.values()].find((one) => str(one['type']) === 'user_input_request' && str(rec(one['nativeItemRef'])['nativeId']) === native) ?? null;
  }

  private tool(item: Rec, shape: { name: string; tool: ToolKind; title: string; detail: string; path: string | null }, parent: string | null, at: number, given?: string): AgentEvent[] {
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
    if (ended && !done) {
      const exitCode = num(item['exitCode']);
      const failed = status === 'failed' || status === 'interrupted' || item['outputIndicatesFailure'] === true || (exitCode !== null && exitCode !== 0);
      out.push({ type: 'tool-done', id: entry, status: status === 'declined' || status === 'cancelled' ? 'denied' : failed ? 'failed' : 'done', output: output === '' ? null : output, diff: diffOf(item), exitCode, at: ms(item['completedAt']) ?? at });
    }
    this.told.set(entry, { entry, kind: 'tool', sig, output, done: done || ended });
    return out;
  }

  /** The output T3 withheld on the wire, fetched with `getTurnItem`: the call is told it in full. */
  filledOutput(item: unknown): AgentEvent[] {
    const one = rec(item);
    const id = str(one['id']);
    const entry = shortId('c', id);
    const told = this.told.get(entry);
    const output = outputOf(one);
    if (!told || output === '' || output === told.output) return [];
    this.told.set(entry, { ...told, output });
    return [{ type: 'tool-done', id: entry, status: one['outputIndicatesFailure'] === true || (num(one['exitCode']) ?? 0) !== 0 ? 'failed' : 'done', output, diff: null, exitCode: num(one['exitCode']), at: ms(one['completedAt']) ?? 0 }];
  }

  // ----- what waits for the user ------------------------------------------------------------------

  private requestChanged(request: Rec): AgentEvent[] {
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
    const at = ms(request['createdAt']) ?? 0;
    if (kind === 'user_input') {
      // The questions are the item's: without it there is nothing to show yet (it follows in the same instant).
      if (!item) return [];
      const questions: AgentQuestion[] = (Array.isArray(item['questions']) ? (item['questions'] as unknown[]).map(rec) : []).map((q) => ({
        id: fitsMozelId(str(q['id'])) ? str(q['id']) : shortId('a', str(q['id'])),
        header: str(q['header']),
        question: str(q['question']),
        options: (Array.isArray(q['options']) ? (q['options'] as unknown[]).map(rec) : []).map((option) => ({ label: str(option['label']), description: str(option['description']), ...(strOr(option['preview']) ? { preview: str(option['preview']) } : {}) })),
        multi: q['multiSelect'] === true,
        ...(q['allowCustomAnswer'] === false ? { custom: false } : {}),
        // T3's panel: the agent's proposed answer in the field, and a question it may be left unanswered.
        ...(typeof q['initialAnswer'] === 'string' && q['allowCustomAnswer'] !== false ? { initial: q['initialAnswer'] } : {}),
        ...(q['required'] === false ? { optional: true } : {}),
      }));
      this.shownRequests.set(id, mozelId);
      // T3 lets a question be put away unanswered where it would take a message instead (its `responseMode`).
      const dismissible = str(item['responseMode']) === 'message' || str(rec(request['responseCapability'])['type']) === 'message';
      const asked: AgentRequest = { id: mozelId, kind: 'question', entry: null, questions, at, ...(dismissible ? { dismissible: true } : {}) };
      return [{ type: 'request', request: asked }];
    }
    if (!item && kind !== 'auth_refresh') return [];
    if (kind === 'auth_refresh') return this.notice(id, 'warn', 'It needs to sign in again: do it in T3 Code');
    // The call it asks about: the item of the same tool call (the provider's own id names both), else the last open one.
    const native = str(rec(item!['nativeItemRef'])['nativeId']);
    const target = [...this.items.values()].find((one) => one !== item && native !== '' && str(rec(one['nativeItemRef'])['nativeId']) === native) ?? null;
    const entry = target ? shortId('c', str(target['id'])) : null;
    // A web search or fetch is asked as a "command" by T3's Claude adapter: its call (a `web_search` item) says it.
    const tool = target?.['type'] === 'web_search' ? 'web' : (REQUEST_TOOL[kind] ?? 'other');
    const prompt = str(item!['prompt']);
    const detail = target?.['type'] === 'command_execution' ? str(target['input']) : target?.['type'] === 'file_change' ? str(target['fileName']) : prompt;
    const options = Array.isArray(item!['options']) ? (item!['options'] as unknown[]).map(rec) : [];
    const choices: PermissionChoice[] = options.length > 0 ? options.flatMap((option) => (DECISION_CHOICE[str(option['decision'])] ? [{ id: DECISION_CHOICE[str(option['decision'])]!, label: str(option['label']), option: str(option['decision']), ...(strOr(option['warning']) ? { warning: str(option['warning']) } : {}) }] : [])) : DEFAULT_CHOICES;
    // T3's own words for why it asks under full access (`fullAccessOverride`, its `fullAccessOverrideExplanation`), and for a
    // request its provider can no longer take an answer to (`responseCapability: not_resumable`).
    const override = str(item!['fullAccessOverride']);
    const why = override === 'ask_rule' ? T3_ASK_RULE : override === 'provider_check' ? T3_PROVIDER_CHECK : '';
    const stale = str(rec(request['responseCapability'])['type']) === 'not_resumable' ? T3_GONE : '';
    // Mozel's reach slider on the card, its stops T3's three accept decisions:
    // once, for this session (`acceptForSession`), always (`acceptAlways`). A decision the request's own options leave
    // out is a hollow stop. Decline and Cancel stay as presses (Cancel under More). A request without options offers what
    // T3's own card offers then (its DEFAULT_APPROVAL_OPTIONS: Approve, Always allow this session, Decline, Cancel), never
    // Always: T3's Claude adapter takes only accept and acceptForSession as an allow, and answered `acceptAlways` it
    // tells Claude "User declined tool execution."
    const offered = options.length > 0 ? new Set(options.map((option) => str(option['decision']))) : new Set(['accept', 'acceptForSession']);
    const reach: ApprovalReach = {
      stops: [
        { id: 'once', label: 'Once', says: '' },
        { id: 'conversation', label: 'This session', says: 'T3 Code, this session', ...(offered.has('acceptForSession') ? {} : { off: true }) },
        { id: 'everywhere', label: 'Always', says: 'T3 Code, always', ...(offered.has('acceptAlways') ? {} : { off: true }) },
      ],
      rule: prompt || 'this call',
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
      ...(strOr(item!['reason']) ? { reason: str(item!['reason']) } : {}),
      ...(why ? { why } : {}),
      ...(stale ? { stale } : {}),
    };
    this.shownRequests.set(id, mozelId);
    return [{ type: 'request', request: asked }];
  }

  /** Whether T3 takes words with a refusal (the request's `responseCapability.supportsFeedback`). */
  takesFeedback(requestId: string): boolean {
    return rec(this.requestOf(requestId)?.['responseCapability'])['supportsFeedback'] === true;
  }

  /** A plan that waits for the word to build it, while the thread plans and no run is at work: Mozel's plan card. */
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

/** A provider thread that only keeps a seat for the next run (T3 contracts' isQueuedProviderThreadPlaceholder). */
function queuedSeat(one: Rec): boolean {
  return one['status'] === 'not_loaded' && (one['firstRunOrdinal'] ?? null) === null && (one['nativeThreadRef'] ?? null) === null && (one['providerSessionId'] ?? null) === null;
}

function byOrdinal(a: Rec, b: Rec): number {
  return (num(a['ordinal']) ?? 0) - (num(b['ordinal']) ?? 0) || (ms(a['startedAt']) ?? 0) - (ms(b['startedAt']) ?? 0);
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

/** What a call printed or answered, as T3 has it on the item. */
/** The tools by which an agent asks the user (T3 shows them as a call beside the request's own item). */
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ask_user_question', 'request_user_input']);

/** The questions of a call's input, else of the request's item: an id (T3 keys answers by it, or by the words) and the words. */
function questionsOf(call: Rec, request: Rec | null): Array<{ id: string; question: string }> {
  const from = (list: unknown): Array<{ id: string; question: string }> => (Array.isArray(list) ? (list as unknown[]).map(rec) : []).map((q) => ({ id: str(q['id']) || str(q['question']), question: str(q['question']) || str(q['header']) })).filter((q) => q.question !== '');
  const own = from(rec(call['input'])['questions']);
  if (own.length > 0) return own;
  return request ? from(request['questions']) : [];
}

/** An answer in words, as T3 keeps it: a string, a list of them (several chosen), or a record holding `answers`. */
function answerText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(answerText).filter(Boolean).join(', ');
  if (value && typeof value === 'object') return answerText((value as Rec)['answers']);
  return '';
}

function outputOf(item: Rec): string {
  const type = str(item['type']);
  if (type === 'command_execution') return str(item['output']);
  if (type === 'subagent') return str(item['result']) || str(item['progress']);
  if (type === 'dynamic_tool') return jsonWords(item['output']);
  // T3's result names its file `fileName` (with `line`, `column`, `preview`; its contracts' `FileSearchResult`).
  if (type === 'file_search') return (Array.isArray(item['results']) ? (item['results'] as unknown[]).map(rec) : []).map((one) => { const file = str(one['fileName']) || str(one['path']) || str(one['file']); const line = typeof one['line'] === 'number' ? `:${one['line']}` : ''; return file ? `${file}${line}${str(one['preview']) ? `  ${oneLine(str(one['preview']), 120)}` : ''}` : ''; }).filter(Boolean).join('\n');
  if (type === 'web_search') return (Array.isArray(item['results']) ? (item['results'] as unknown[]).map(rec) : []).map((one) => [str(one['title']), str(one['url'])].filter(Boolean).join(' · ')).filter(Boolean).join('\n');
  return '';
}

/** What a file change changed, as a unified diff: T3's own where it sent one, else made from the texts before and after. */
function diffOf(item: Rec): string | null {
  if (str(item['type']) !== 'file_change') return null;
  if (str(item['diffStr']) !== '') return str(item['diffStr']);
  if (typeof item['oldStr'] === 'string' || typeof item['newStr'] === 'string') return diffOfTexts(str(item['oldStr']), str(item['newStr']));
  const changes = Array.isArray(item['changes']) ? (item['changes'] as unknown[]).map(rec) : [];
  const parts = changes.map((change) => (str(change['diff']) !== '' ? str(change['diff']) : typeof change['oldStr'] === 'string' || typeof change['newStr'] === 'string' ? diffOfTexts(str(change['oldStr']), str(change['newStr'])) : '')).filter(Boolean);
  return parts.length > 0 ? parts.join('\n') : null;
}
