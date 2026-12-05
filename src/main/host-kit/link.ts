// The link every host's adapter is built on (docs/decisions/0016-host-kit.md, the host kit): the state Settings shows,
// connecting one at a time, the backoff (2 s doubling to 30 s), the generation every late answer is checked against, a
// wake that asks an open socket whether it is alive, the capabilities as the host's `true`s over a table of `false`s,
// the verbs a host lacks refused in its own words, and its app opened by its bundle id. What the host's protocol says
// (where it is, how Mozel proves itself, its hello, its lists, every command) is the host's, as the hooks below.
//
// Two rules are the kit's: a connect that was overtaken while it waited (the host turned off, a forget, a newer connect)
// ends there, saying nothing, never at "Connected" or "error" for a link that has moved on; and a thread nobody follows
// has "Finished" only when the host has no work left from its turn (`keepLine`).

import { heldStatus, type AgentHostCapabilities, type AgentHostId, type AgentHostState, type AgentHostStateKind, type HostLine, type HostProject, type HostScope, type HostSnoozeTime, type HostView } from '../../shared/agent-hosts.ts';
import { reduceThread, summaryOf, type AgentCapabilities, type AgentCatalog, type AgentEvent, type AgentThread, type ThreadSummary } from '../../shared/agent.ts';
import type { Task } from '../../shared/tasks.ts';
import { summaryOfLine, taskOfLine } from '../../shared/host-kit/rows.ts';
import { shownWords } from '../../shared/host-context.ts';

export interface HostLinkDeps {
  stateChanged: (state: AgentHostState) => void;
  listChanged: () => void;
  /** One event of one conversation Mozel shows, numbered as the engine's are (`agent:event`). */
  event: (threadId: string, seq: number, event: AgentEvent) => void;
  /** A thread asks, finished or failed: heard of where the user is. */
  attention?: (threadId: string, title: string, why: 'request' | 'done' | 'failed') => void;
  /** How long to wait between tries while the host is not there (tests give less). */
  retryMs?: number;
}

/** What a connect ends in when it does not connect: the state, its words, and whether to try again by itself. */
export interface HostRefusal {
  kind: AgentHostStateKind;
  said: string;
  retry?: boolean;
}

/** The verbs a host may lack, each refused in the host's words (`lacks`) where it does not write it. */
export type HostVerb = 'settle' | 'unarchive' | 'snooze' | 'pin' | 'markUnread' | 'autoSettle' | 'fork' | 'queued' | 'ensureScratch' | 'createFromThread';

/** The capability that says a verb is there, where one does (a unit test holds the two together). */
export const VERB_CAPABILITY: Partial<Record<HostVerb, keyof AgentHostCapabilities>> = {
  settle: 'settle',
  snooze: 'snooze',
  pin: 'pin',
  markUnread: 'markUnread',
  autoSettle: 'autoSettle',
  fork: 'fork',
  queued: 'queue',
  ensureScratch: 'scratch',
};

/** Every capability off: a host says only what it has. */
const NOTHING: Omit<AgentHostCapabilities, 'pairing'> = {
  scopes: false,
  queue: false,
  steer: false,
  projects: false,
  scratch: false,
  worktree: false,
  settle: false,
  snooze: false,
  pin: false,
  archive: false,
  delete: false,
  fork: false,
  markUnread: false,
  rename: false,
  autoSettle: false,
  plan: false,
  model: false,
  effort: false,
  access: false,
  search: false,
  openApp: false,
};

/** Why nothing can begin, in the host's words, by state (`said` comes first where the state carries it). */
export interface WhyWords {
  off: string;
  'needs-pairing': string;
  'not-running': string;
  connecting: string;
  protocol: string;
  /** Any other state without words of its own. */
  unreachable: string;
  /** A call made while no socket is open. */
  notConnected: string;
}

/** How many conversations are followed at once (the ones last opened; one at work or asking is kept). */
const FOLLOWED_MAX = 16;

/** A conversation Mozel follows: the kit's part (a host adds how it reads the thread). */
export interface KitMirror {
  thread: AgentThread;
  /** The number of the last event the page was told. */
  seq: number;
  /** Read whole from the host once (until then events are kept, not told). */
  loaded: boolean;
  draft: string;
  stash: string;
  viewedAt: number;
  /** The work the host runs after the turn ended, as Mozel last showed it (`heldStatus`); null: none. */
  held?: string | null;
}

/** A socket as the kit needs it: whether calls can be made, and how to end it. */
export interface HostSocket {
  readonly open: boolean;
  close(): void;
}

export abstract class HostLink<S extends HostSocket, F, M extends KitMirror = KitMirror> {
  abstract readonly id: AgentHostId;
  abstract readonly name: string;
  protected readonly kit: HostLinkDeps;
  protected enabled = false;
  protected socket: S | null = null;
  protected stateNow: AgentHostState = { kind: 'off', origin: null, version: null, label: null, projects: 0, threads: 0, said: '', scopes: [] };
  /** Each connect, disconnect and lost socket moves it on: what an older one finds after an `await` is no longer its own. */
  protected generation = 0;
  protected connecting: Promise<void> | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  protected retryDelay = 0;
  protected readonly projects = new Map<string, HostProject>();
  /** The host's lines, by its own id. */
  protected readonly lines = new Map<string, HostLine>();
  /** The conversations Mozel follows, by Mozel's id. */
  protected readonly mirrors = new Map<string, M>();

  constructor(kit: HostLinkDeps) {
    this.kit = kit;
  }

  // ----- what the host writes ------------------------------------------------------------------

  /** What the host has (its `true`s and how it pairs); everything else is off. */
  protected abstract readonly has: Partial<AgentHostCapabilities> & Pick<AgentHostCapabilities, 'pairing'>;
  /** The words for each verb it lacks. */
  protected abstract readonly lacks: Partial<Record<HostVerb, string>>;
  protected abstract readonly why: WhyWords;
  /** Its app on this Mac (`open -b`), or none. */
  protected abstract readonly bundleId: string | null;
  /** Where the host is and how Mozel proves itself, or why it cannot be reached. */
  protected abstract discover(): Promise<{ found: F } | { refused: HostRefusal }>;
  protected abstract makeSocket(found: F, onClose: (why: string) => void): S;
  /** The hello or handshake, and the host's own checks of what it says (its protocol). */
  protected abstract greet(socket: S, found: F): Promise<void>;
  /** The lists, and the pushes that keep them. */
  protected abstract follow(socket: S, generation: number): Promise<void>;
  /** What a failed connect ends in (a refused credential forgotten here, where the host's word is the last). */
  protected abstract refusal(error: unknown, found: F): Promise<HostRefusal> | HostRefusal;
  /** One question an open socket must answer to be kept (a wake after sleep). */
  protected abstract alive(socket: S): Promise<unknown>;
  /** Everything else the host listed, forgotten (turned off); the projects and lines are the kit's. */
  protected abstract clearLists(): void;
  /** Settings' block, but its kind and its words. */
  protected abstract stateOf(kind: AgentHostStateKind): Omit<AgentHostState, 'kind' | 'said'>;
  /** What the host forgets with the socket (a subscription's key, its timers); after a disconnect and a lost socket. */
  protected dropped(): void {
    /* nothing by default */
  }

  // ----- the host (shared/agent-hosts.ts) ------------------------------------------------------

  capabilities(): AgentHostCapabilities {
    return { ...NOTHING, ...this.has };
  }

  scopesAsked(): HostScope[] {
    return [];
  }

  /** The host's own app on this Mac, by its bundle id; false where it is not installed or there is none. */
  async openApp(): Promise<boolean> {
    if (process.platform !== 'darwin' || this.bundleId === null) return false;
    const bundleId = this.bundleId;
    const { execFile } = await import('node:child_process');
    return new Promise<boolean>((resolve) => execFile('open', ['-b', bundleId], (error) => resolve(!error)));
  }

  // ----- the state -----------------------------------------------------------------------------

  state(): AgentHostState {
    return this.stateNow;
  }

  protected setState(kind: AgentHostStateKind, said = ''): void {
    const next: AgentHostState = { kind, ...this.stateOf(kind), said };
    if (JSON.stringify(next) === JSON.stringify(this.stateNow)) return;
    this.stateNow = next;
    this.kit.stateChanged(next);
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) {
      this.disconnect();
      this.projects.clear();
      this.lines.clear();
      this.mirrors.clear();
      this.clearLists();
      this.setState('off');
      this.kit.listChanged();
      return;
    }
    this.retryDelay = 0;
    void this.connect();
  }

  get on(): boolean {
    return this.enabled;
  }

  wake(): void {
    if (!this.enabled) return;
    if (this.socket?.open) {
      // A socket that slept may be dead without knowing: asked once; one that answers stays.
      const socket = this.socket;
      void this.alive(socket).catch(() => this.socket?.close());
      return;
    }
    this.retryDelay = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    void this.connect();
  }

  protected retry(): void {
    if (!this.enabled || this.retryTimer) return;
    const base = this.kit.retryMs ?? 2_000;
    this.retryDelay = Math.min(this.retryDelay === 0 ? base : this.retryDelay * 2, 30_000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, this.retryDelay);
    this.retryTimer.unref?.();
  }

  protected disconnect(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.dropped();
    this.generation += 1;
    socket?.close();
  }

  /** One connect at a time: a second call waits for the one under way. */
  protected connect(): Promise<void> {
    this.connecting ??= this.connectOnce().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connectOnce(): Promise<void> {
    if (!this.enabled || this.socket?.open) return;
    const started = this.generation;
    const discovered = await this.discover();
    // Turned off, forgotten or disconnected while the host was being found: that connect is no longer this link's.
    if (!this.enabled || started !== this.generation) return;
    if ('refused' in discovered) {
      this.setState(discovered.refused.kind, discovered.refused.said);
      if (discovered.refused.retry) this.retry();
      return;
    }
    const found = discovered.found;
    this.setState('connecting');
    const generation = (this.generation += 1);
    const socket = this.makeSocket(found, (why) => this.lost(generation, why));
    this.socket = socket;
    try {
      await this.greet(socket, found);
      if (generation !== this.generation) return socket.close();
      this.retryDelay = 0;
      await this.follow(socket, generation);
      if (generation !== this.generation) return;
      this.setState('connected');
    } catch (error) {
      if (generation !== this.generation) return;
      socket.close();
      this.socket = null;
      const refused = await this.refusal(error, found);
      if (generation !== this.generation) return;
      this.setState(refused.kind, refused.said);
      if (refused.retry) this.retry();
    }
  }

  private lost(generation: number, why: string): void {
    if (generation !== this.generation) return;
    this.socket = null;
    this.dropped();
    if (!this.enabled) return;
    console.warn(`[${this.id}] the connection was lost:`, why);
    this.setState('connecting', `The connection to ${this.name} was lost: trying again`);
    this.retry();
  }

  /** A new credential was written: the link connects again with it (a connect under way, begun without it, ends first). */
  protected async reconnect(): Promise<void> {
    this.disconnect();
    // Else this one would await that connect and stand at "Connecting…".
    await this.connecting?.catch(() => undefined);
    this.enabled = true;
    this.retryDelay = 0;
    await this.connect();
  }

  whyNot(): string | null {
    if (!this.enabled) return this.why.off;
    const { kind, said } = this.stateNow;
    switch (kind) {
      case 'connected':
        return null;
      case 'needs-pairing':
        return said || this.why['needs-pairing'];
      case 'not-running':
        return this.why['not-running'];
      case 'connecting':
        return this.why.connecting;
      case 'protocol':
        return said || this.why.protocol;
      default:
        return said ? `${this.name}: ${said}` : this.why.unreachable;
    }
  }

  /** The open socket, or why there is none, in the host's words. */
  protected ready(): S {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? this.why.notConnected);
    return socket;
  }

  shutdown(): void {
    this.enabled = false;
    this.disconnect();
  }

  // ----- the lists: projects and lines -----------------------------------------------------------

  /** Mozel's preset for the host's conversations (a summary's and a task's `presetId`). */
  protected abstract readonly preset: string;
  /** The host's own id of a conversation of Mozel's; null where it is not one of this host's. */
  protected abstract ownIdOf(threadId: string): string | null;
  /** A line's root folder: its project's, else where the host says it runs. */
  protected abstract rootOf(line: HostLine, project: HostProject | null): string;
  /** Whether a line that stopped stopped on an error (the host's word for it). */
  protected failedLine(line: HostLine): boolean {
    return line.status === 'failed';
  }

  /**
   * A line kept, and what a thread nobody follows says from its line alone: it asks; it finished or failed. "Finished"
   * waits while the host still runs work the turn left (`held`: a sub-agent, background work), and is said when that ends
   * (for every host).
   */
  protected keepLine(line: HostLine): void {
    const was = this.lines.get(line.id);
    this.lines.set(line.id, line);
    if (!was || this.followed(line.threadId)) return;
    const why = this.failedLine(line) ? 'failed' : 'done';
    if (!was.pending && line.pending?.blocking) this.kit.attention?.(line.threadId, line.title, 'request');
    else if (was.activity && !line.activity && !line.held) this.kit.attention?.(line.threadId, line.title, why);
    else if (was.held && !line.held && !line.activity) this.kit.attention?.(line.threadId, line.title, why);
  }

  protected dropLine(id: string): boolean {
    return this.lines.delete(id);
  }

  projectList(): HostProject[] {
    return [...this.projects.values()];
  }

  projectOfRoot(root: string): HostProject | null {
    return [...this.projects.values()].find((project) => project.root === root) ?? null;
  }

  /** The threads Mozel shows: every one the host lists that is not archived or removed, in their projects. */
  threads(): Array<HostLine & { root: string; project: HostProject | null }> {
    return [...this.lines.values()]
      .map((line) => {
        const project = this.projects.get(line.projectId) ?? null;
        return { ...line, project, root: this.rootOf(line, project) };
      })
      .filter((line) => !line.archived && !line.deleted && line.root !== '');
  }

  line(threadId: string): HostLine | null {
    const id = this.ownIdOf(threadId);
    return (id !== null ? this.lines.get(id) : undefined) ?? null;
  }

  owns(threadId: string): boolean {
    const id = this.ownIdOf(threadId);
    return id !== null && (this.lines.has(id) || this.followed(threadId));
  }

  summaries(): ThreadSummary[] {
    return this.threads().map((line) => this.followedSummary(line) ?? { ...summaryOfLine(line, line.worktreePath ?? line.root), presetId: this.preset });
  }

  tasks(tabOf: (threadId: string) => string | null): Task[] {
    return this.threads().map((line) => ({ ...taskOfLine(line, line.project, tabOf(line.threadId)), presetId: this.preset }));
  }

  // ----- following a conversation ------------------------------------------------------------------

  /** A conversation's first form before the host's own is read: its line's facts. */
  protected abstract placeholder(line: HostLine): AgentThread;
  /** The mirror of a conversation Mozel begins to follow (the kit's part from `blankMirror`). */
  protected abstract newMirror(line: HostLine): M;
  /** A view of the conversation: `fresh` when following began here (the host is told, its thread read). */
  protected abstract opened(threadId: string, mirror: M, fresh: boolean): void;
  protected abstract conversationCapabilities(): AgentCapabilities;
  protected abstract catalogOf(threadId: string, mirror: M): AgentCatalog;
  /** What the conversation's bar names (the agent's program, and the host). */
  protected abstract agentLabel(threadId: string, mirror: M): string;
  /** An event as the page is told it (a host may name the pictures it keeps); as it came by default. */
  protected decorate(event: AgentEvent): AgentEvent {
    return event;
  }
  /** The thread rebuilt from the host's whole reading, before the page is told it again (a host may say where it was read). */
  protected rebuilt(_mirror: M, thread: AgentThread): AgentThread {
    return thread;
  }

  protected blankMirror(line: HostLine): KitMirror {
    return { thread: this.placeholder(line), seq: 0, loaded: false, draft: '', stash: '', viewedAt: Date.now() };
  }

  /** The conversation as a page begins to show it; following it begins here. */
  view(threadId: string): HostView | null {
    let mirror = this.mirrors.get(threadId);
    const fresh = !mirror;
    if (!mirror) {
      const line = this.line(threadId);
      if (!line) return null;
      mirror = this.newMirror(line);
      this.mirrors.set(threadId, mirror);
      this.trim();
    }
    this.opened(threadId, mirror, fresh);
    mirror.viewedAt = Date.now();
    return { thread: { ...mirror.thread, draft: mirror.draft, stash: mirror.stash }, seq: mirror.seq, capabilities: this.conversationCapabilities(), catalog: this.catalogOf(threadId, mirror), agent: this.agentLabel(threadId, mirror) };
  }

  thread(threadId: string): AgentThread | undefined {
    return this.mirrors.get(threadId)?.thread;
  }

  /** At most 16 followed: the least recently viewed of those at rest go (one at work or asking is kept). */
  protected trim(): void {
    if (this.mirrors.size <= FOLLOWED_MAX) return;
    const idle = [...this.mirrors.entries()].filter(([, mirror]) => mirror.thread.status === 'idle' || mirror.thread.status === 'failed').sort((a, b) => a[1].viewedAt - b[1].viewedAt);
    for (const [threadId] of idle.slice(0, this.mirrors.size - FOLLOWED_MAX)) this.mirrors.delete(threadId);
  }

  /** Whether Mozel follows the thread (then its own events say that it asks or ended). */
  protected followed(threadId: string): boolean {
    return this.mirrors.has(threadId);
  }

  /** The summary of a thread Mozel has read whole; null: the summary is drawn from its line. */
  protected followedSummary(line: HostLine): ThreadSummary | null {
    const mirror = this.mirrors.get(line.threadId);
    if (!mirror?.loaded) return null;
    const summary = summaryOf(mirror.thread);
    return { ...summary, title: line.title, updatedAt: Math.max(summary.updatedAt, line.updatedAt) };
  }

  /**
   * The conversation read whole from the host (its tail, a snapshot): rebuilt from its line's placeholder, and the page
   * told to read it again. Every way the host reads a thread whole ends here.
   */
  protected reset(threadId: string, mirror: M, events: AgentEvent[]): void {
    const line = this.line(threadId);
    let thread = line ? this.placeholder(line) : { ...mirror.thread, entries: [], turns: [], requests: [], queue: [], todos: [] };
    const now = Date.now();
    for (const event of events) thread = reduceThread(thread, this.decorate(withShownWords(event)), now);
    mirror.thread = this.rebuilt(mirror, thread);
    mirror.loaded = true;
    this.tellAgain(threadId, mirror);
    this.hold(threadId, mirror);
    this.kit.listChanged();
  }

  /** Events the host pushed or a page it gave after the last one: applied one by one, and what they change is said. */
  protected take(threadId: string, mirror: M, events: AgentEvent[], options: { hold?: boolean } = {}): void {
    const before = mirror.thread;
    for (const event of events) this.apply(threadId, mirror, event);
    if (options.hold && mirror.loaded) this.hold(threadId, mirror);
    if (mirror.thread !== before) this.changed(threadId, before, mirror.thread);
  }

  /** A number skipped: the page's own copy (renderer/lib/threads.ts) reads the whole thread again. */
  protected tellAgain(threadId: string, mirror: M): void {
    mirror.seq += 2;
    this.kit.event(threadId, mirror.seq, { type: 'background', tasks: [] });
  }

  protected apply(threadId: string, mirror: M, given: AgentEvent): void {
    const event = this.decorate(withShownWords(given));
    const next = reduceThread(mirror.thread, event, Date.now());
    if (next === mirror.thread) return;
    mirror.thread = next;
    if (!mirror.loaded) return;
    mirror.seq += 1;
    this.kit.event(threadId, mirror.seq, event);
    if (event.type !== 'status') this.hold(threadId, mirror);
  }

  /** What a followed thread says when it changes: it asks; its turn ended (unless work the turn left still runs). */
  private changed(threadId: string, before: AgentThread, after: AgentThread): void {
    if (after.requests.length > before.requests.length) this.kit.attention?.(threadId, after.title, 'request');
    const last = after.turns.at(-1);
    // (Done waits while work the turn left still runs: `hold` says it when that ends.)
    if (last && last.status !== 'running' && before.turns.at(-1)?.status === 'running' && (last.status === 'failed' || !this.mirrors.get(threadId)?.held)) this.kit.attention?.(threadId, after.title, last.status === 'failed' ? 'failed' : 'done');
    if (JSON.stringify(summaryOf(before)) !== JSON.stringify(summaryOf(after))) this.kit.listChanged();
  }

  /** The followed thread works while the host runs work its turn left (its line's `held`), in the host's words. */
  protected hold(threadId: string, mirror: M): void {
    const held = this.line(threadId)?.held ?? null;
    const was = mirror.held ?? null;
    const event = heldStatus(mirror.thread, held, was);
    mirror.held = held;
    if (event) this.apply(threadId, mirror, event);
    if (was !== null && held === null && mirror.thread.turns.at(-1)?.status !== 'running') this.kit.attention?.(threadId, mirror.thread.title, 'done');
  }

  draft(threadId: string, text: string, which: 'draft' | 'stash' = 'draft'): void {
    const mirror = this.mirrors.get(threadId);
    if (mirror) mirror[which] = text;
  }

  // ----- what a host lacks -----------------------------------------------------------------------

  protected lack(verb: HostVerb): Promise<never> {
    return Promise.reject(new Error(this.lacks[verb] ?? `${this.name} has no ${verb}`));
  }

  /** The words for every verb the host lacks (the conformance of `capabilities()` with them is tested). */
  lackWords(): Partial<Record<HostVerb, string>> {
    return { ...this.lacks };
  }

  settle(_threadId: string, _settled: boolean): Promise<void> {
    return this.lack('settle');
  }
  unarchive(_threadId: string): Promise<void> {
    return this.lack('unarchive');
  }
  snooze(_threadId: string, _until: number | null): Promise<void> {
    return this.lack('snooze');
  }
  snoozeTimes(_now?: number): HostSnoozeTime[] {
    return [];
  }
  pin(_threadId: string, _pinned: boolean): Promise<void> {
    return this.lack('pin');
  }
  markUnread(_threadId: string): Promise<void> {
    return this.lack('markUnread');
  }
  autoSettle(_threadId: string, _enabled: boolean): Promise<void> {
    return this.lack('autoSettle');
  }
  fork(_threadId: string, _turnId: string | null, _title?: string): Promise<string> {
    return this.lack('fork');
  }
  queued(_threadId: string, _turnId: string, _change: { text: string | null } | 'steer'): Promise<void> {
    return this.lack('queued');
  }
  ensureScratch(): Promise<string> {
    return this.lack('ensureScratch');
  }
  createFromThread(_threadId: string): Promise<string> {
    return this.lack('createFromThread');
  }
  scratchProject(): HostProject | null {
    return null;
  }
  isScratch(_threadId: string): boolean {
    return false;
  }
  archivedOf(_root: string): Array<{ threadId: string; title: string; at: number }> {
    return [];
  }
  turnFiles(_threadId: string, _turnId: string): Array<{ path: string; status: string }> {
    return [];
  }
  turnDiff(_threadId: string, _turnId: string, _file: string): Promise<string> {
    return Promise.resolve('');
  }
}

/**
 * A message of the user's as its bubble shows it: what Mozel told the agent with it (a board's or a page's words, sent in
 * the text to a host that has no structured context) is not the user's (shared/host-context.ts).
 */
function withShownWords(event: AgentEvent): AgentEvent {
  if (event.type !== 'user' || event.origin) return event;
  const text = shownWords(event.text);
  return text === event.text ? event : { ...event, text };
}
