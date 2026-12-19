// The engine: every conversation with an agent that Mozel keeps.
//
// It owns the list of threads (the model in shared/agent.ts), keeps each in its own file in the profile, starts and
// ends the provider's program through a driver, and carries out what the page asks: send, queue or steer a message,
// stop, answer a request, change model or access, take a turn back.
//
// It knows nothing of windows, tabs or tasks. It reports only through the `event`, `changed` and `attention`
// callbacks, so a whole conversation can run in a test against a stand-in program.

import { randomUUID } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  helpersBehind,
  driverOf,
  newThread,
  GOAL_TEXT_MAX,
  GOAL_TURNS_MAX,
  goalMet,
  goalPrompt,
  handoffContext,
  shouldRotate,
  compactWay,
  editedPlanWords,
  overLimit,
  tokensUsed,
  tokenWords,
  HOLD_MAX_MS,
  taskReports,
  PLAN_GO,
  isPlanMode,
  reduceThread,
  withheldEvent,
  searchSaid,
  summaryOf,
  threadFromRecord,
  type AgentAccess,
  type AgentAnswer,
  type AgentRequest,
  type AgentCapabilities,
  type AgentCatalog,
  type AgentModel,
  type AgentEvent,
  type AgentThread,
  type AgentTurn,
  type PresetDriver,
  type QueuedMessage,
  type ThreadSummary,
  type UsageReport,
  type AgentDriverId,
  type AgentBackgroundTask,
  type OutputTail,
  DIRS_MAX,
} from '../../shared/agent.ts';
import { cutNote, cutTurn } from '../../shared/cut-turn.ts';
import { stopAllowed } from '../../shared/approval-reach.ts';
import { ASIDE_KEPT_MS } from '../../shared/score.ts';
import type { Approvals } from '../approvals.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from '../store.ts';
import { captureCheckpoint, checkpointDiff, checkpointFiles, checkpointRef, dropCheckpoints, restoreCheckpoint, type Checkpoint } from './checkpoints.ts';
import { EMPTY_CATALOG, type AgentDriver, type AgentImage, type DriverSession } from './driver.ts';
import { movedLockWords, tidyIndexLock, type MovedLock } from './index-lock.ts';
import { WriterLocks } from './writer-lock.ts';
import { keptFromRecord, requestFromRecord } from '../../shared/keeper-wire.ts';

/** Names the conversations the last quit cut off. Lives beside the conversations' files. */
const GO_ON_FILE = 'go-on.json';
/** One lock per conversation, so only one program writes to it (main/agent/writer-lock.ts). */
const LOCKS_DIR = 'locks';

interface EnginePreset {
  id: string;
  name: string;
  command: string;
  args: string[];
  driver?: PresetDriver | undefined;
  /** The defaults a new conversation with this preset starts with. */
  model?: string | undefined;
  access?: AgentAccess | undefined;
  plan?: boolean | undefined;
}

interface EngineDeps {
  dir: string;
  presets: () => EnginePreset[];
  drivers: Partial<Record<AgentThread['driver'], AgentDriver>>;
  /**
   * Why no agent program may start now, or null when one may. While it returns a reason, no session starts (the turn
   * fails with that reason) and no catalog is fetched (the last one is kept). See docs/SECURITY.md, "AI only through a host".
   */
  refuse?: () => string | null;
  /** The environment agent programs start in (the user's shell environment). */
  environment: () => Promise<Record<string, string>>;
  /** Extra variables for a conversation's program: its preset's and its task's (MOZEL_*). */
  extraEnv?: (threadId: string, presetId: string) => Record<string, string> | Promise<Record<string, string>>;
  find: (command: string) => Promise<string | null>;
  /** True when the thread has its own worktree, so taking a turn back may move its branch. */
  ownsFolder?: (thread: AgentThread) => boolean;
  event: (threadId: string, seq: number, event: AgentEvent) => void;
  /** Called with all summaries when what the sidebar shows of a thread changed. */
  changed: (summaries: ThreadSummary[]) => void;
  attention?: (thread: AgentThread, why: 'request' | 'done' | 'failed') => void;
  now?: () => number;
  /** How long an idle program is kept before it is ended. It is resumed when needed. */
  idleMs?: number;
  capture?: (cwd: string, ref: string) => Promise<Checkpoint | null>;
  /** Whether to ask the provider for a suggested next message. Read each time a program starts. */
  suggest?: () => boolean;
  /** The door URL and token this conversation's agent may use to start tasks, or null. Read each time a program starts. */
  door?: (threadId: string) => { url: string; token: string } | null;
  goalTurns?: number;
  /** Whether agent programs run at a lower priority. Read each time a program starts. */
  gentle?: () => boolean;
  /** Called when a turn ends, however it ended. Used to report to the agent that started the task. */
  turnEnded?: (thread: AgentThread, status: 'completed' | 'interrupted' | 'failed') => void;
  /** Extra instructions for the agent when its program starts (a resident's standing words). */
  instructions?: (thread: AgentThread) => string | null;
  /**
   * Hidden context sent with the user's words when their turn begins (a page conversation gets the page: main/page-chat.ts),
   * and the short notice shown above the words. Null for none.
   */
  turnContext?: (thread: AgentThread) => Promise<{ context: string; notice: string } | null>;
  /** A program reported its plan's usage (for the account, not the conversation). */
  usage?: (driver: AgentDriverId, report: UsageReport) => void;
  /** A program reported all its background commands (shown by main/agent/behind.ts). */
  background?: (threadId: string, tasks: AgentBackgroundTask[]) => void;
  /** True while something the program started still runs (a server in use): the program is not ended for idleness. */
  holds?: (threadId: string) => boolean;
  tidyIndexLock?: (cwd: string) => Promise<MovedLock | null>;
  /** Approval reach, saved permissions and Mozel's own rules for Codex (main/approvals.ts). Without it every request offers only Allow and Deny. */
  approvals?: Approvals;
}

interface NewThread {
  presetId: string;
  cwd: string;
  title: string;
  access?: AgentAccess | undefined;
  plan?: boolean | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
}

interface IncomingImage {
  mediaType: string;
  /** Base64. */
  data: string;
}

interface ThreadView {
  thread: AgentThread;
  /** The number of the last event already folded into `thread`. Later events are applied on top. */
  seq: number;
  capabilities: AgentCapabilities;
  catalog: AgentCatalog;
  agent: string;
}

interface RewindResult {
  ok: boolean;
  message: string;
  /** The turn's first message, returned to the composer. */
  text: string;
}

interface Live {
  thread: AgentThread;
  seq: number;
  session: DriverSession | null;
  /** The PID of the program while one runs. Its lock names it (main/agent/writer-lock.ts). */
  pid: number | null;
  /** The turn's first message as sent to the program, with Mozel's prefix, so it can be resent whole. */
  sent: { userId: string; text: string } | null;
  /** Counts programs started for this thread. Events from an older one are dropped. */
  generation: number;
  /** A setting changed that needs the program restarted before the next turn. */
  restart: boolean;
  /** The user stopped a turn before it reached the program. */
  cancelled: boolean;
  buffer: Extract<AgentEvent, { type: 'text' | 'thinking' | 'tool-output' }> | null;
  bufferTimer: NodeJS.Timeout | null;
  stopTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  holdTimer: NodeJS.Timeout | null;
  saver: DebouncedSaver;
  problem: string;
  /** Checkpoints being written now. Removing the conversation waits for them so they are dropped too. */
  captures: Set<Promise<unknown>>;
  /** Reports from tasks its agent started, sent to it when it is idle. In memory only: lost on quit. */
  reports: string[];
  /** The environment its program last started with (decides which settings files the agent reads). */
  env: Record<string, string>;
  /** Permission requests whose reach is still being computed. A request that goes away meanwhile is dropped. */
  weighing: Set<string>;
}

const VERSION = 1;
const NO_CAPABILITIES: AgentCapabilities = { steer: false, images: false, rewind: false, plan: false, access: ['supervised'], refusalWords: false, fork: false };
const IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const IMAGE_NAME = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGES_MAX = 8;
/** Streamed text is sent to the page in batches, not one message per token. */
const BURST_MS = 30;
/** A program that does not end its turn when asked is killed after this. */
const STOP_AFTER_MS = 5_000;
/** How long Mozel's own request waits for the user before it counts as denied. */
const OWN_ASK_MS = 10 * 60_000;
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/;
const NAMED_MAX = 12;
/** A turn stops waiting for a checkpoint after this and goes on without it. */
const CHECKPOINT_WAIT_MS = 15_000;
const DEFAULT_IDLE_MS = 15 * 60_000;

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T | null> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });

const running = (thread: AgentThread): AgentTurn | undefined => {
  const last = thread.turns[thread.turns.length - 1];
  return last?.status === 'running' ? last : undefined;
};

/** True when one folder is, contains or is inside the other: restoring files in one restores them in both. */
export function sharesFolder(a: string, b: string): boolean {
  const within = (child: string, parent: string): boolean => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  return within(a, b) || within(b, a);
}

/**
 * A copy of a conversation as it was before it was rewound, kept in its own file under `aside/`. While aside it is not
 * listed and no program runs for it. Brought back, it becomes a conversation again under its own id. Dropped after a week.
 */
interface Aside {
  id: string;
  of: string;
  at: number;
  /** The first turn removed by the rewind. */
  first: string;
  files: boolean;
  thread: AgentThread;
}

const ASIDE_DIR = 'aside';
const ASIDES_A_THREAD = 8;

export class AgentEngine {
  private readonly threads = new Map<string, Live>();
  private readonly asides = new Map<string, Aside>();
  /** Aside writes in progress. Shutdown waits for them. */
  private readonly asideWrites = new Set<Promise<void>>();
  private readonly catalogs = new Map<string, AgentCatalog>();
  /** Models the user named, per preset. Offered beside the agent's own list. */
  private readonly named = new Map<string, string[]>();
  private readonly asking = new Map<string, Promise<AgentCatalog>>();
  private readonly deps: EngineDeps;
  private readonly now: () => number;
  private summaryTimer: NodeJS.Timeout | null = null;
  private readonly catalogSaver = new DebouncedSaver(500);
  private readonly writers: WriterLocks;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.writers = new WriterLocks(path.join(deps.dir, LOCKS_DIR));
  }

  // ----- the list -----

  async load(): Promise<void> {
    const names = await readdir(this.deps.dir).catch(() => [] as string[]);
    for (const name of names) {
      if (!/^[A-Za-z0-9-]+\.json$/.test(name) || name === 'catalog.json' || name === GO_ON_FILE) continue;
      const raw = await readJsonFile(path.join(this.deps.dir, name));
      const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['thread'] : null;
      // A conversation whose program ran in the keeper: load it as it stood (turn running, requests waiting) and resume the
      // run from the last event the file holds.
      const kept = raw && typeof raw === 'object' && !Array.isArray(raw) ? keptFromRecord((raw as Record<string, unknown>)['kept']) : null;
      const said = record && typeof record === 'object' ? (record as Record<string, unknown>)['driver'] : null;
      const driver = kept && (said === 'claude' || said === 'codex' || said === 'acp') ? this.deps.drivers[said] : undefined;
      const adopt = kept && driver?.adopt ? driver : undefined;
      const thread = threadFromRecord(record, this.now(), adopt ? { live: true, request: requestFromRecord } : undefined);
      if (!thread || `${thread.id}.json` !== name) continue;
      const live = this.live(thread);
      this.threads.set(thread.id, live);
      if (adopt && kept) this.adoptRun(live, adopt, kept.run, kept.n);
    }
    const kept = await readJsonFile(path.join(this.deps.dir, 'catalog.json'));
    const presets = kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, unknown>)['presets'] : null;
    if (presets && typeof presets === 'object') {
      for (const [presetId, value] of Object.entries(presets as Record<string, unknown>)) {
        const catalog = catalogFromRecord(value);
        if (catalog) this.catalogs.set(presetId, catalog);
      }
    }
    const named = kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, unknown>)['named'] : null;
    if (named && typeof named === 'object') {
      for (const [presetId, value] of Object.entries(named as Record<string, unknown>)) {
        const models = Array.isArray(value) ? value.filter((model): model is string => typeof model === 'string' && MODEL_NAME.test(model)).slice(0, NAMED_MAX) : [];
        if (models.length > 0) this.named.set(presetId, models);
      }
    }
    // A message held at quit is still held, or due now.
    for (const live of this.threads.values()) this.arm(live);
    const aside = await readdir(path.join(this.deps.dir, ASIDE_DIR)).catch(() => [] as string[]);
    for (const name of aside) {
      if (!/^[A-Za-z0-9-]+\.json$/.test(name)) continue;
      const raw = await readJsonFile(path.join(this.deps.dir, ASIDE_DIR, name));
      const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
      const thread = record ? threadFromRecord(record['thread'], this.now()) : null;
      const of = record?.['of'];
      const at = record?.['at'];
      const first = record?.['first'];
      if (!thread || `${thread.id}.json` !== name || typeof of !== 'string' || typeof at !== 'number' || typeof first !== 'string') continue;
      this.asides.set(thread.id, { id: thread.id, of, at, first, files: record?.['files'] === true, thread });
    }
    this.expireAsides();
  }

  private live(thread: AgentThread): Live {
    return { thread, seq: 0, session: null, pid: null, sent: null, generation: 0, restart: false, cancelled: false, buffer: null, bufferTimer: null, stopTimer: null, idleTimer: null, holdTimer: null, captures: new Set(), saver: new DebouncedSaver(400), problem: '', reports: [], env: {}, weighing: new Set() };
  }

  list(): ThreadSummary[] {
    return [...this.threads.values()].map((live) => summaryOf(live.thread));
  }

  has(threadId: string): boolean {
    return this.threads.has(threadId);
  }

  thread(threadId: string): AgentThread | undefined {
    return this.threads.get(threadId)?.thread;
  }

  view(threadId: string): ThreadView | null {
    const live = this.threads.get(threadId);
    if (!live) return null;
    this.flushBuffer(live);
    const preset = this.deps.presets().find((p) => p.id === live.thread.presetId);
    return { thread: live.thread, seq: live.seq, capabilities: this.capabilities(live.thread), catalog: this.offered(live.thread.presetId), agent: preset?.name ?? live.thread.presetId };
  }

  private driver(thread: Pick<AgentThread, 'driver'>): AgentDriver | undefined {
    return this.deps.drivers[thread.driver];
  }

  private capabilities(thread: AgentThread): AgentCapabilities {
    const said = { ...(this.driver(thread)?.capabilities ?? NO_CAPABILITIES), ...(this.threads.get(thread.id)?.session?.can?.() ?? {}) };
    // An agent that can fork a session from any message (Claude's adapter) supports rewind and fork.
    const own = this.offered(thread.presetId).forks === 'message' ? { ...said, rewind: true, fork: true } : said;
    // An agent with its own planning mode can plan first, whatever its driver reports.
    return own.plan || !this.offered(thread.presetId).modes.some((mode) => isPlanMode(mode.id)) ? own : { ...own, plan: true };
  }

  /** A new, empty conversation. Nothing starts until its first message. */
  create(init: NewThread): AgentThread {
    const preset = this.deps.presets().find((p) => p.id === init.presetId);
    const driver = preset ? driverOf(preset) : null;
    if (!preset || !driver || !this.deps.drivers[driver]) throw new Error('This preset has no conversation of Mozel’s own: it runs in a terminal');
    if (!path.isAbsolute(init.cwd)) throw new Error('That folder is not there');
    const capabilities = this.deps.drivers[driver].capabilities;
    // Fields the caller omits come from the preset's defaults.
    const wanted = init.access !== undefined ? init.access : preset.access;
    const access = wanted && capabilities.access.includes(wanted) ? wanted : 'supervised';
    const plan = init.plan !== undefined ? init.plan : preset.plan === true;
    const model = init.model !== undefined ? init.model : (preset.model ?? null);
    const thread = newThread({ id: randomUUID(), presetId: preset.id, driver, cwd: init.cwd, title: init.title.slice(0, 200) || 'New task', access, plan: plan && capabilities.plan, model, effort: init.effort ?? null }, this.now());
    const live = this.live(thread);
    this.threads.set(thread.id, live);
    this.save(live);
    this.summaries();
    return thread;
  }

  // ----- events -----

  private apply(live: Live, raw: AgentEvent): void {
    // Output of a command that prints secrets stops here: it is not drawn, saved or sent to the page.
    const event = withheldEvent(live.thread, raw);
    const next = reduceThread(live.thread, event, this.now());
    if (next === live.thread) return;
    live.thread = next;
    this.emit(live, event);
    this.save(live);
    this.summaries();
    if (event.type === 'queue') this.arm(live);
  }

  // ----- held messages -----

  /** Sets the conversation's single timer to the earliest held message (or snooze end) not yet due. */
  private arm(live: Live): void {
    if (live.holdTimer) clearTimeout(live.holdTimer);
    live.holdTimer = null;
    const now = this.now();
    const times = [...live.thread.queue.map((queued) => queued.after), live.thread.snooze ?? undefined].filter((after): after is number => after !== undefined);
    if (times.length === 0) return;
    const first = Math.min(...times);
    // setTimeout cannot wait more than about 24 days: the timer fires early and is set again.
    live.holdTimer = setTimeout(() => {
      live.holdTimer = null;
      void this.due(live).catch((error: unknown) => console.warn('[agent] a held message could not be sent:', error));
    }, Math.min(Math.max(0, first - now), 2 ** 31 - 1));
    live.holdTimer.unref();
  }

  /**
   * A held message is due. If the conversation is idle it starts a turn. While a turn runs it joins the queue and goes
   * after that turn if it completes.
   */
  private async due(live: Live): Promise<void> {
    if (this.threads.get(live.thread.id) !== live) return;
    const now = this.now();
    // A snoozed conversation wakes: what it held back is reported now.
    if (live.thread.snooze !== null && live.thread.snooze <= now) {
      this.apply(live, { type: 'snooze', until: null });
      if (live.thread.requests.length > 0) this.deps.attention?.(live.thread, 'request');
      else if (live.thread.unseen) this.deps.attention?.(live.thread, live.thread.turns.at(-1)?.status === 'failed' ? 'failed' : 'done');
    }
    const next = live.thread.queue.find((queued) => queued.after !== undefined && queued.after <= now);
    const busy = live.thread.status === 'working' || live.thread.status === 'waiting' || live.thread.status === 'starting';
    if (next && !busy) {
      this.apply(live, { type: 'queue', queue: live.thread.queue.filter((queued) => queued.id !== next.id) });
      await this.begin(live, next.text, next.images);
    }
    if (this.threads.get(live.thread.id) === live) this.arm(live);
  }

  private emit(live: Live, event: AgentEvent): void {
    const grows = ((event.type === 'text' || event.type === 'thinking') && event.append && !event.done) || event.type === 'tool-output';
    if (grows) {
      const held = live.buffer;
      if (held && held.type === event.type && held.id === event.id) {
        held.text += event.text;
        return;
      }
      this.flushBuffer(live);
      live.buffer = { ...event };
      live.bufferTimer = setTimeout(() => this.flushBuffer(live), BURST_MS);
      return;
    }
    this.flushBuffer(live);
    live.seq += 1;
    this.deps.event(live.thread.id, live.seq, event);
  }

  private flushBuffer(live: Live): void {
    if (live.bufferTimer) clearTimeout(live.bufferTimer);
    live.bufferTimer = null;
    const held = live.buffer;
    live.buffer = null;
    if (!held) return;
    live.seq += 1;
    this.deps.event(live.thread.id, live.seq, held);
  }

  private save(live: Live): void {
    const file = path.join(this.deps.dir, `${live.thread.id}.json`);
    live.saver.schedule(() => {
      if (this.threads.get(live.thread.id) !== live) return Promise.resolve();
      // A keeper run: its position goes in the same write as the thread, and the keeper is told once it is on disk, so it
      // can drop acknowledged events.
      const kept = live.session?.kept;
      const mark = kept ? { run: kept.run, n: kept.n() } : null;
      return writeJsonFileAtomic(file, { version: VERSION, thread: live.thread, ...(mark ? { kept: mark } : {}) }).then(() => {
        if (mark && kept) kept.saved(mark.n);
      });
    });
  }

  /**
   * Resumes a keeper run that continued while Mozel was closed: the session is the kept one, and its output since the last
   * saved event is replayed without notifying the user again.
   */
  private adoptRun(live: Live, driver: AgentDriver, run: string, after: number): void {
    const generation = (live.generation += 1);
    const mine = (): boolean => live.generation === generation && this.threads.get(live.thread.id) === live;
    const preset = this.deps.presets().find((p) => p.id === live.thread.presetId);
    live.session = driver.adopt!({
      run,
      after,
      launch: { access: live.thread.access, model: this.modelNow(live.thread), effort: live.thread.effort },
      thread: { id: live.thread.id, title: live.thread.title, agent: preset?.name ?? live.thread.presetId },
      emit: (event) => {
        if (mine()) this.fromDriver(live, event);
      },
      catalog: (catalog) => this.keepCatalog(live.thread.presetId, catalog),
      exited: (said) => {
        if (mine()) this.exited(live, said);
      },
      now: this.now,
    });
  }

  /** True while replaying output from while Mozel was closed: the keeper already notified the user. */
  private quiet(live: Live): boolean {
    return live.session?.kept?.replaying() === true;
  }

  private summaries(): void {
    if (this.summaryTimer) return;
    this.summaryTimer = setTimeout(() => {
      this.summaryTimer = null;
      const list = this.list();
      // Notify only when what a row, mark or strip shows changed, not on every streamed token: the sidebar redraws its rows
      // on notice, and a row redrawn under a press loses the click.
      const key = JSON.stringify(list.map((line) => ({ ...line, lastSaid: line.status === 'working' ? '' : line.lastSaid, updatedAt: 0 })));
      if (key === this.summaryKey) return;
      this.summaryKey = key;
      this.deps.changed(list);
    }, 40);
  }
  private summaryKey = '';

  async flush(): Promise<void> {
    await Promise.all([...this.threads.values()].map((live) => live.saver.flush()));
    await this.catalogSaver.flush();
    await Promise.all([...this.asideWrites]);
  }

  pid(threadId: string): number | null {
    return this.threads.get(threadId)?.session?.pid?.() ?? null;
  }

  /**
   * Sets one of the agent's other options (Fast mode, a persona). A running program is told and echoes it back;
   * otherwise it is stored for the next program.
   */
  setOption(threadId: string, id: string, value: string | boolean): void {
    const live = this.need(threadId);
    const option = live.thread.options.find((entry) => entry.id === id);
    if (!option || (option.kind === 'boolean' ? typeof value !== 'boolean' : typeof value !== 'string' || !option.values.some((entry) => entry.value === value))) throw new Error('The agent does not offer that');
    if (live.session?.setOption?.(id, value)) return;
    this.apply(live, { type: 'options', options: live.thread.options.map((entry) => (entry.id === id ? { ...entry, value } : entry)) });
  }

  /** Asks the agent to stop one helper agent by the call that started it. The turn goes on. */
  stopHelper(threadId: string, callId: string): void {
    if (!(this.threads.get(threadId)?.session?.stopHelper?.(callId) ?? false)) throw new Error('This helper cannot be stopped alone now: stop the whole turn instead');
  }

  stopTask(threadId: string, taskId: string): boolean {
    return this.threads.get(threadId)?.session?.stopTask?.(taskId) ?? false;
  }

  async taskOutput(threadId: string, taskId: string): Promise<OutputTail | null> {
    return (await this.threads.get(threadId)?.session?.taskOutput?.(taskId)) ?? null;
  }

  /** Asks the program for plan usage again; false when none runs or it was asked moments ago. */
  askUsage(threadId: string, press: boolean): boolean {
    return this.threads.get(threadId)?.session?.askUsage?.(press) ?? false;
  }

  working(): string[] {
    return [...this.threads.values()].filter((live) => live.thread.turns.some((turn) => turn.status === 'running')).map((live) => live.thread.id);
  }

  /**
   * Writes the conversations a quit cut off to a file read on the next start. Only a clean quit writes it, so after a
   * crash each one waits for the user to press Go on.
   */
  private async noteCutOff(ids: readonly string[]): Promise<void> {
    const file = path.join(this.deps.dir, GO_ON_FILE);
    if (ids.length === 0) return void (await rm(file, { force: true }).catch(() => undefined));
    await mkdir(this.deps.dir, { recursive: true }).catch(() => undefined);
    await writeJsonFileAtomic(file, { version: 1, at: this.now(), threads: ids }).catch(() => undefined);
  }

  /**
   * Tells each conversation the last quit cut off why it stopped and asks it to go on. The file is read once, then removed.
   * Only a conversation whose last turn is still the cut-off one goes on; one the user wrote to since stays as it is.
   */
  async goOnAfterQuit(enabled: boolean, words: string): Promise<string[]> {
    const file = path.join(this.deps.dir, GO_ON_FILE);
    const kept = await readJsonFile(file);
    await rm(file, { force: true }).catch(() => undefined);
    const ids = kept && typeof kept === 'object' && !Array.isArray(kept) && Array.isArray((kept as Record<string, unknown>)['threads']) ? ((kept as Record<string, unknown>)['threads'] as unknown[]).filter((id): id is string => typeof id === 'string').slice(0, 50) : [];
    if (!enabled) return [];
    const went: string[] = [];
    for (const id of ids) {
      const last = this.threads.get(id)?.thread.turns.at(-1);
      if (!last || last.status !== 'interrupted' || last.closed !== true) continue;
      await this.send(id, { text: words, origin: 'resume' }).then(
        () => went.push(id),
        (err: unknown) => console.warn('[agents] could not go on after the quit:', err instanceof Error ? err.message : err),
      );
    }
    return went;
  }

  /** The keeper run behind a conversation's session; null when its program runs in Mozel itself, or none runs. */
  keptRun(threadId: string): string | null {
    return this.threads.get(threadId)?.session?.kept?.run ?? null;
  }

  /** Conversations a quit cuts off: those mid-turn whose program runs in Mozel, not in the keeper. */
  cutByQuit(): string[] {
    return this.working().filter((id) => !this.threads.get(id)?.session?.kept);
  }

  /**
   * Ends every program and flushes unsaved state before the app exits. A program in the keeper keeps running (its file
   * records its position) unless `stopKept` is set (Quit and Stop Agents).
   */
  async shutdown(options: { stopKept?: boolean } = {}): Promise<void> {
    const stopKept = options.stopKept === true;
    await this.noteCutOff(stopKept ? this.working() : this.cutByQuit());
    const ending: Array<Promise<void>> = [];
    for (const live of this.threads.values()) {
      this.clearTimers(live);
      this.flushBuffer(live);
      if (live.session?.kept && !stopKept) {
        this.save(live);
        continue;
      }
      live.generation += 1;
      const session: (DriverSession & { stopAndWait?: () => Promise<void> }) | null = live.session;
      if (session?.kept && session.stopAndWait) ending.push(session.stopAndWait());
      else session?.stop();
      live.session = null;
      // The run position is removed from the file, so the next start treats the turn as cut off by the quit.
      if (session?.kept) this.save(live);
      // The lock goes once the process has. A program still alive after Mozel exits is stopped on the next start.
      this.released(live);
    }
    await Promise.all(ending);
    await this.flush();
  }

  /** The program ended or was asked to. Its lock is released once its process has gone. */
  private released(live: Live): void {
    const pid = live.pid;
    live.pid = null;
    if (pid !== null) void this.writers.release(live.thread.id, pid).catch(() => undefined);
  }

  /**
   * Runs before a turn. Stops any still-running program the lock names for this conversation (one writer). After a cut-off
   * turn, or a program Mozel never saw end, moves aside a git index lock the run may have left if nothing uses it
   * (main/agent/index-lock.ts).
   */
  private async leftovers(live: Live, cut: boolean): Promise<MovedLock | null> {
    const cleared = await this.writers.clear(live.thread.id, live.session?.pid?.() ?? null).catch(() => ({ found: false }) as const);
    const unseen = cleared.found && (!cleared.ownRun || cleared.stopped);
    if (!cut && !unseen) return null;
    return (this.deps.tidyIndexLock ?? tidyIndexLock)(live.thread.cwd).catch(() => null);
  }

  private clearTimers(live: Live): void {
    for (const timer of [live.stopTimer, live.idleTimer, live.holdTimer]) if (timer) clearTimeout(timer);
    live.stopTimer = null;
    live.idleTimer = null;
    live.holdTimer = null;
  }

  // ----- the program -----

  private async session(live: Live): Promise<DriverSession | null> {
    if (live.session && !live.restart) return live.session;
    this.endProgram(live);
    const thread = live.thread;
    const refused = this.deps.refuse?.() ?? null;
    if (refused) {
      live.problem = refused;
      return null;
    }
    const preset = this.deps.presets().find((p) => p.id === thread.presetId);
    const driver = this.driver(thread);
    if (!preset || !driver) {
      live.problem = 'The preset this conversation was started with is gone (Settings › Agents)';
      return null;
    }
    const program = await this.deps.find(preset.command);
    if (!program) {
      live.problem = `“${preset.command}” was not found. Is ${preset.name} installed, and on your shell’s PATH?`;
      return null;
    }
    const env = { ...(await this.deps.environment()), ...((await this.deps.extraEnv?.(live.thread.id, preset.id)) ?? {}) };
    live.env = env;
    // Create the conversation's files folder before the program is told it may read it.
    await mkdir(this.filesDir(thread.id), { recursive: true }).catch(() => undefined);
    // One writer: a program its lock names that still runs (left by a crashed Mozel, or still exiting) is stopped before
    // another starts in the same folder (main/agent/writer-lock.ts).
    await this.writers.clear(thread.id, null).catch(() => undefined);
    // Stopped or removed during the lookups above.
    if (this.threads.get(thread.id) !== live || live.cancelled) return null;
    const generation = (live.generation += 1);
    const mine = (): boolean => live.generation === generation && this.threads.get(thread.id) === live;
    live.session = driver.start({
      program,
      args: preset.args,
      cwd: thread.cwd,
      env,
      launch: { readDirs: [this.filesDir(live.thread.id), ...(live.thread.dirs ?? [])], dirs: [...(live.thread.dirs ?? [])], sandboxed: live.thread.sandboxed === true, model: this.modelNow(live.thread), effort: live.thread.effort, access: live.thread.access, plan: live.thread.plan, resume: live.thread.sessionRef, rewind: live.thread.rewind, gentle: this.deps.gentle?.() ?? false, suggest: this.deps.suggest?.() ?? false, mode: live.thread.mode, door: this.deps.door?.(live.thread.id) ?? null, instructions: this.deps.instructions?.(live.thread) ?? null, options: live.thread.options },
      emit: (event) => {
        if (mine()) this.fromDriver(live, event);
      },
      catalog: (catalog) => this.keepCatalog(preset.id, catalog),
      exited: (said) => {
        if (mine()) this.exited(live, said);
      },
      now: this.now,
      thread: { id: thread.id, title: thread.title, agent: preset.name },
    });
    // A keeper run: its `run.json` is its lock, and its position is saved at once so a crash can resume the run.
    if (live.session.kept) {
      this.save(live);
      void live.saver.flush();
      return live.session;
    }
    // Recorded at once so a crash right after still finds it.
    live.pid = live.session.pid?.() ?? null;
    if (live.pid !== null) this.writers.take(thread.id, { pid: live.pid, program, args: preset.args });
    return live.session;
  }

  private endProgram(live: Live): void {
    const kept = live.session?.kept;
    live.generation += 1;
    live.restart = false;
    live.session?.stop();
    live.session = null;
    this.released(live);
    this.settleOwnOf(live.thread.id);
    if (kept) this.save(live);
  }

  /** Mozel's own requests shown in a conversation's card (an upload from a lent tab), with their resolvers. */
  private readonly own = new Map<string, { threadId: string; settle: (allowed: boolean) => void; timer: NodeJS.Timeout }>();

  /**
   * Asks the user in the conversation's card, like an agent request, with Allow and Deny; true when allowed. The request
   * belongs to the running turn: the turn ending, the program ending or ten minutes without an answer count as no.
   */
  askUser(threadId: string, request: Omit<Extract<AgentRequest, { kind: 'permission' }>, 'id' | 'at' | 'choices'>): Promise<boolean> {
    const live = this.need(threadId);
    if (!running(live.thread)) return Promise.resolve(false);
    const id = `own-${randomUUID().slice(0, 8)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settleOwn(id, false), OWN_ASK_MS);
      this.own.set(id, { threadId, settle: resolve, timer });
      this.apply(live, { type: 'request', request: { ...request, id, at: this.now(), choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] } });
      if (!this.asleep(live)) this.deps.attention?.(live.thread, 'request');
    });
  }

  private settleOwn(id: string, allowed: boolean): void {
    const own = this.own.get(id);
    if (!own) return;
    this.own.delete(id);
    clearTimeout(own.timer);
    const live = this.threads.get(own.threadId);
    if (live?.thread.requests.some((request) => request.id === id)) this.apply(live, { type: 'request-gone', id });
    own.settle(allowed);
  }

  /** Answers no to every pending request of Mozel's own in a conversation (its turn or program ended). */
  private settleOwnOf(threadId: string): void {
    for (const [id, own] of [...this.own]) if (own.threadId === threadId) this.settleOwn(id, false);
  }

  private fromDriver(live: Live, event: AgentEvent): void {
    this.restIdle(live);
    if (event.type === 'usage') {
      this.deps.usage?.(live.thread.driver, event.usage);
      return;
    }
    if (event.type === 'background') {
      this.deps.background?.(live.thread.id, event.tasks);
      return;
    }
    // A turn the program starts by itself: Claude Code does this when a background helper ends while no turn runs
    // (shared/agent-claude.ts `ownTurn`). It is opened like Mozel's own turns and saved at once. While a turn of Mozel's
    // runs or is starting, the output goes into that turn instead.
    if (event.type === 'turn-started') {
      if (running(live.thread) || live.thread.status === 'starting') return;
      this.apply(live, event);
      void live.saver.flush();
      return;
    }
    if (event.type === 'turn-ended') {
      this.settleOwnOf(live.thread.id);
      const turn = running(live.thread);
      if (live.stopTimer) clearTimeout(live.stopTimer);
      live.stopTimer = null;
      this.apply(live, event);
      // Save a turn's end at once, not debounced: a restart must find it.
      void live.saver.flush();
      if (turn) void this.afterTurn(live, turn.id, event.status, this.quiet(live));
      return;
    }
    // A permission request is weighed first (its reach; a saved rule may answer it) and shown afterwards.
    if (event.type === 'request' && event.request.kind === 'permission' && this.deps.approvals) {
      live.weighing.add(event.request.id);
      void this.weigh(live, event.request).catch((error: unknown) => console.warn('[agent] a request could not be weighed:', error));
      return;
    }
    if (event.type === 'request-gone' && live.weighing.delete(event.id)) return;
    this.apply(live, event);
    // Save a command's start at once: if Mozel stops now, the next run knows what was in progress and tells the agent
    // (shared/cut-turn.ts).
    if (event.type === 'tool' && event.tool === 'command') void live.saver.flush();
    if (event.type === 'request' && !this.asleep(live) && !this.quiet(live)) this.deps.attention?.(live.thread, 'request');
  }

  /**
   * Prepares a permission request before it is shown. A saved project rule (Codex) may answer it and leave a receipt under
   * the call; otherwise its reach is computed (settings files are read for denials) and it is shown. A request that went
   * away meanwhile (the turn ended) is dropped.
   */
  private async weigh(live: Live, request: Extract<AgentRequest, { kind: 'permission' }>): Promise<void> {
    const approvals = this.deps.approvals!;
    const generation = live.generation;
    // Wait for the driver's own emit to return: it records the request as pending only then, and an answer given inside
    // that emit would find nothing to answer.
    await Promise.resolve();
    const own = approvals.answersItself(live.thread, request);
    if (own) {
      if (!live.weighing.delete(request.id) || live.generation !== generation) return;
      live.session?.answer({ requestId: request.id, choice: 'allow' });
      if (request.entry) this.apply(live, { type: 'leave', id: request.entry, leave: own });
      return;
    }
    const quiet = this.quiet(live);
    const reach = await approvals.reachFor(live.thread, request, live.env);
    if (!live.weighing.delete(request.id) || live.generation !== generation) return;
    this.apply(live, { type: 'request', request: reach ? { ...request, reach } : request });
    if (!this.asleep(live) && !quiet) this.deps.attention?.(live.thread, 'request');
  }

  /** Revokes a saved approval (its receipt's Undo, Agent setup's Forget) and tells the running program. */
  async undoLeave(leaveId: string): Promise<void> {
    const approvals = this.deps.approvals;
    if (!approvals) throw new Error('Nothing is kept of approvals here');
    const undone = await approvals.undo(leaveId);
    if (!undone) throw new Error('That leave is no longer here');
    const live = this.threads.get(undone.leave.threadId);
    if (!live) return;
    if (undone.tell?.kind === 'claude-session') live.session?.forgetLeave?.(undone.tell.updates);
    // Mark every receipt of this approval in the conversation as revoked (one rule may have answered several calls).
    for (const entry of live.thread.entries) if (entry.kind === 'tool' && entry.leave?.id === leaveId && !entry.leave.undone) this.apply(live, { type: 'leave', id: entry.id, leave: { ...entry.leave, undone: true } });
  }

  /** Snoozed and not yet woken: nothing is reported until then. */
  private asleep(live: Live): boolean {
    return live.thread.snooze !== null && live.thread.snooze > this.now();
  }

  /** Snoozes a conversation until a time, or wakes it (null). What it held back is reported when it wakes. */
  snooze(threadId: string, until: number | null): void {
    const live = this.need(threadId);
    const now = this.now();
    this.apply(live, { type: 'snooze', until: until !== null && until > now ? Math.min(until, now + HOLD_MAX_MS) : null });
    this.arm(live);
  }

  /**
   * Settles a finished conversation. Only an idle one can be settled: not working, asking or holding a queued message.
   * Its program ends and is resumed if the conversation is brought back and written to.
   */
  settle(threadId: string): void {
    const live = this.need(threadId);
    const thread = live.thread;
    // A pending request also means a turn is running: say what it waits for, not that it works.
    if (thread.requests.length > 0) throw new Error('It asks you something: answer before settling it');
    if (running(thread) || thread.status === 'starting' || thread.status === 'working') throw new Error('It is still at work: stop it, or let it end, before settling it');
    if (thread.queue.length > 0) throw new Error('A message still waits to be sent in it');
    this.endProgram(live);
    this.apply(live, { type: 'settled', at: this.now() });
    this.arm(live);
    void live.saver.flush();
  }

  unsettle(threadId: string): void {
    this.apply(this.need(threadId), { type: 'settled', at: null });
  }

  /** The program exited by itself. A running turn fails; a conversation the provider no longer has starts a new session. */
  private exited(live: Live, said: string | null): void {
    if (live.session?.kept) this.save(live);
    live.session = null;
    live.generation += 1;
    this.released(live);
    // Its background helpers ended with it: clear their stoppable marks.
    for (const entry of live.thread.entries) if (entry.kind === 'tool' && entry.stoppable === true) this.apply(live, { type: 'tool-stoppable', id: entry.id, stoppable: false });
    const turn = running(live.thread);
    if (!turn) return;
    const lines = (said ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const last = lines.slice(-3).join(' · ').slice(0, 500);
    const answered = live.thread.entries.some((entry) => entry.turn === turn.id && entry.kind !== 'user');
    if (!answered && live.thread.sessionRef !== null && /no conversation found|(session|thread|conversation|rollout).*(not found|does not exist|unknown)|no message found|unknown (session|thread)/i.test(said ?? '')) {
      // The provider no longer has the session: say so once, and resend the message to a new session.
      const first = live.thread.entries.find((entry) => entry.turn === turn.id && entry.kind === 'user');
      this.apply(live, { type: 'session-lost' });
      this.apply(live, { type: 'notice', id: randomUUID(), level: 'warn', text: 'The agent no longer has this conversation. It goes on from here without what was said before.' });
      if (first?.kind === 'user') {
        // Resend it as first sent, with Mozel's prefix (a cut-off note, earlier context).
        void this.deliver(live, first.id, live.sent?.userId === first.id ? live.sent.text : first.text, first.images);
        return;
      }
    }
    // Cut: the state of its calls when the program exited is unknown. The next message tells the agent.
    this.fromDriver(live, { type: 'turn-ended', status: 'failed', error: last || 'The agent’s program ended before it answered', usage: null, cost: null, at: this.now(), cut: true });
  }

  /** An idle program is ended after a while to free memory. It is resumed with the next message. */
  private restIdle(live: Live): void {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = setTimeout(() => {
      live.idleTimer = null;
      if (live.session && !running(live.thread) && live.thread.status !== 'starting' && this.deps.holds?.(live.thread.id) !== true && helpersBehind(live.thread) === 0) this.endProgram(live);
      else if (live.session) this.restIdle(live);
    }, this.deps.idleMs ?? DEFAULT_IDLE_MS);
    live.idleTimer.unref();
  }

  // ----- a message -----

  /**
   * A user message. When idle it starts a turn. While a turn runs it is queued, or with `steer` goes into the running
   * turn where the provider supports it.
   */
  async send(threadId: string, message: { text: string; images?: IncomingImage[]; steer?: boolean; after?: number; origin?: 'review' | 'resume' | 'beat' | 'parent' | 'teammate'; from?: string }): Promise<void> {
    const live = this.need(threadId);
    const text = message.text.replace(/\r\n?/g, '\n');
    const images = await this.keepImages(live, message.images ?? []);
    if (text.trim() === '' && images.length === 0) return;
    const thread = live.thread;
    // A request is pending while no turn runs (a plan shown at the end of its turn): the message answers it rather than
    // waiting behind a turn that does not exist.
    const waits = thread.status === 'waiting' && running(thread) !== undefined;
    // Held until a time (such as a usage limit reset): it waits above the field and sends itself when due.
    if (message.after !== undefined && message.after > this.now()) {
      this.apply(live, { type: 'queue', queue: [...thread.queue, { id: randomUUID(), text, images, after: Math.min(message.after, this.now() + HOLD_MAX_MS) }] });
      return;
    }
    if (thread.status === 'working' || waits || thread.status === 'starting') {
      if (message.steer && live.session && running(thread) && this.capabilities(thread).steer) {
        const id = randomUUID();
        this.apply(live, { type: 'user', id, text, images, at: this.now() });
        live.session.send(id, text, await this.loadImages(live, images), true);
        return;
      }
      // Another agent's message is queued like the user's and keeps its sender.
      const said = (message.origin === 'parent' || message.origin === 'teammate') && message.from ? { origin: message.origin, from: message.from } : {};
      this.apply(live, { type: 'queue', queue: [...thread.queue, { id: randomUUID(), text, images, ...said }] });
      return;
    }
    // Over its token limit: throw so the words stay in the field and the user sees why.
    if (overLimit(thread)) throw new Error(`It has used ${tokenWords(tokensUsed(thread))} of its limit of ${tokenWords(thread.tokenLimit ?? 0)} tokens: raise the limit in its menu, or take it off`);
    await this.begin(live, text, images, message.origin, message.from);
  }

  /**
   * Imports a session the agent's own program kept (Claude Code's or Codex's history) into a new conversation: its turns as
   * they were, and its session, which the next message resumes rather than hands over.
   */
  adopt(threadId: string, sessionRef: string, said: ReadonlyArray<{ role: 'user' | 'agent'; text: string; at: number }>, from: string): void {
    const live = this.need(threadId);
    if (live.thread.turns.length > 0) throw new Error('Only a new conversation takes a session in');
    let open = false;
    let at = said[0]?.at ?? this.now();
    const end = (): void => {
      if (open) this.apply(live, { type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at });
      open = false;
    };
    for (const one of said) {
      at = one.at;
      if (one.role === 'user') {
        end();
        this.apply(live, { type: 'turn-started', turn: randomUUID(), at, before: null });
        this.apply(live, { type: 'user', id: randomUUID(), text: one.text, images: [], at });
        open = true;
      } else if (open) {
        this.apply(live, { type: 'text', id: randomUUID(), text: one.text, append: false, done: true, parent: null });
      }
    }
    end();
    this.apply(live, { type: 'session', sessionRef, model: null });
    this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Brought in from ${from}'s own history: the next message goes on in the same session.` });
    this.apply(live, { type: 'status', status: 'idle' });
    void live.saver.flush();
  }

  /**
   * Extra folders it may work in. The program learns them at start: an idle program ends here, and the next message
   * restarts it with them in the same session.
   */
  setDirs(threadId: string, dirs: readonly string[]): void {
    const live = this.need(threadId);
    if (running(live.thread) || live.thread.status === 'starting') throw new Error('Its turn is at work: give it another folder when the turn has ended.');
    this.apply(live, { type: 'settings', dirs: [...new Set(dirs)].slice(0, DIRS_MAX) });
    if (live.session) this.endProgram(live);
    void live.saver.flush();
  }

  /** Runs in the agent's own sandbox or not, from the next program start, in the same session. */
  setSandboxed(threadId: string, on: boolean): void {
    const live = this.need(threadId);
    if (running(live.thread) || live.thread.status === 'starting') throw new Error('Its turn is at work: change it when the turn has ended.');
    if ((live.thread.sandboxed === true) === on) return;
    this.apply(live, { type: 'settings', sandboxed: on });
    if (live.session) this.endProgram(live);
    void live.saver.flush();
  }

  /** Its token limit (null: none). A limit below current use blocks new turns. */
  setTokenLimit(threadId: string, tokens: number | null): void {
    const live = this.need(threadId);
    this.apply(live, { type: 'settings', tokenLimit: tokens });
    if (overLimit(live.thread)) this.sayLimit(live);
    void live.saver.flush();
  }

  private sayLimit(live: Live): void {
    const thread = live.thread;
    const words = `It has used ${tokenWords(tokensUsed(thread))} of its limit of ${tokenWords(thread.tokenLimit ?? 0)} tokens: it begins no new turn until the limit is raised or taken off (its menu).`;
    const last = thread.entries.at(-1);
    if (last?.kind === 'notice' && last.text === words) return;
    this.apply(live, { type: 'notice', id: randomUUID(), level: 'warn', text: words });
  }

  private async begin(live: Live, text: string, images: string[], origin?: 'goal' | 'report' | 'review' | 'resume' | 'beat' | 'compact' | 'parent' | 'teammate', from?: string): Promise<void> {
    const threadId = live.thread.id;
    // Over its token limit no turn starts: the user's words are queued above the field; Mozel's own are dropped.
    if (overLimit(live.thread)) {
      if (!origin) this.apply(live, { type: 'queue', queue: [{ id: randomUUID(), text, images }, ...live.thread.queue] });
      this.sayLimit(live);
      return;
    }
    live.cancelled = false;
    this.apply(live, { type: 'status', status: 'starting' });
    const turnId = randomUUID();
    // The previous turn was cut off (Mozel quit or crashed, or the program exited mid-turn): clean up what its run left
    // first, and tell the agent with this message what it was doing.
    const cut = cutTurn(live.thread);
    const moved = await this.leftovers(live, cut !== null);
    if (this.threads.get(threadId) !== live) return;
    // Checkpoint before the turn: the turn's changes are diffed against it, and a rewind restores it.
    const before = await this.capture(live, `${turnId}-b`);
    if (this.threads.get(threadId) !== live) return;
    if (live.cancelled) {
      this.apply(live, { type: 'status', status: 'idle' });
      return;
    }
    const extra = origin === undefined && this.deps.turnContext ? await this.deps.turnContext(live.thread).catch(() => null) : null;
    if (this.threads.get(threadId) !== live) return;
    if (live.cancelled) {
      this.apply(live, { type: 'status', status: 'idle' });
      return;
    }
    // An agent that lacks this conversation's history (handed over, forked or rewound into a new session) gets it with
    // this message: the history first, then the message. The page shows only the message.
    const handed = live.thread.handoff !== null ? handoffContext(live.thread, live.thread.handoff) : '';
    this.apply(live, { type: 'turn-started', turn: turnId, at: this.now(), before: before?.commit ?? null });
    if (extra && extra.notice !== '') this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: extra.notice });
    const userId = randomUUID();
    this.apply(live, { type: 'user', id: userId, text, images, at: this.now(), ...(origin ? { origin } : {}), ...(from ? { from } : {}) });
    if (moved) this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: movedLockWords(moved) });
    if (live.thread.handoff !== null) this.apply(live, { type: 'handoff', from: null });
    // Save the turn's start at once: a crash right after finds what was asked and that it was running.
    void live.saver.flush();
    // Mozel's note on the cut-off turn goes first. A slash command (`/compact`, `/review`) must stay the whole message.
    const note = cut && !text.trimStart().startsWith('/') ? cutNote(live.thread, cut) : '';
    await this.deliver(live, userId, [note, handed, extra?.context ?? '', text].filter((part, at) => part !== '' || at === 3).join('\n\n'), images, origin === 'compact');
  }

  /**
   * Hands the conversation to another preset's agent. The current program ends, and the next message starts the other
   * agent in a new session with this conversation's history. Access and plan mode carry over where supported; model,
   * effort and mode use the new agent's defaults.
   */
  handOver(threadId: string, presetId: string): void {
    const live = this.need(threadId);
    const thread = live.thread;
    if (thread.presetId === presetId) return;
    if (running(thread) || thread.status === 'starting' || thread.status === 'working' || thread.requests.length > 0) throw new Error('It is at work: stop it, or let it end, before handing it over');
    const preset = this.deps.presets().find((p) => p.id === presetId);
    const driver = preset ? driverOf(preset) : null;
    const capabilities = driver ? this.deps.drivers[driver]?.capabilities : undefined;
    if (!preset || !driver || !capabilities) throw new Error('That agent has no conversation of Mozel’s own: it runs in a terminal');
    const from = this.deps.presets().find((p) => p.id === thread.presetId)?.name ?? thread.presetId;
    this.endProgram(live);
    this.apply(live, { type: 'session-lost' });
    const access = capabilities.access.includes(thread.access) ? thread.access : (capabilities.access[0] ?? 'supervised');
    this.apply(live, { type: 'handed', presetId: preset.id, driver, access, plan: thread.plan && capabilities.plan, from });
    if (thread.entries.length > 0) this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Handed from ${from} to ${preset.name}: what was said here goes with the next message.` });
    else this.apply(live, { type: 'handoff', from: null });
    void live.saver.flush();
    this.summaries();
  }

  /**
   * The conversation's folder moved (a quick chat became a project). Its program ends, and the next message starts a
   * fresh session in the new folder with the history, because a program keeps its sessions under the folder it ran in.
   */
  moveTo(threadId: string, cwd: string): void {
    const live = this.need(threadId);
    const thread = live.thread;
    if (running(thread) || thread.status === 'starting' || thread.status === 'working' || thread.requests.length > 0) throw new Error('It is at work: let the turn end, or stop it, before it moves');
    if (!path.isAbsolute(cwd)) throw new Error('That folder is not there');
    const name = this.deps.presets().find((preset) => preset.id === thread.presetId)?.name ?? thread.presetId;
    this.endProgram(live);
    this.apply(live, { type: 'session-lost' });
    this.apply(live, { type: 'moved', cwd });
    if (thread.entries.length > 0) {
      this.apply(live, { type: 'handoff', from: name });
      this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Moved to ${cwd}: the next message begins a fresh session there, with what was said here.` });
    }
    void live.saver.flush();
    this.summaries();
  }

  /** Makes a conversation a resident with standing words ('' for none yet), or an ordinary one again (null). */
  setResident(threadId: string, soul: string | null): void {
    const live = this.need(threadId);
    this.apply(live, { type: 'resident', soul });
    void live.saver.flush();
    this.summaries();
  }

  /**
   * Compacts the agent's context (Claude Code's /compact, Codex's compaction, an ACP agent's compact command) as a turn
   * that ends with the agent's notice. An agent without one gets a fresh session with the newest history, as a resident
   * does when its context fills. Returns which way was used.
   */
  async compact(threadId: string): Promise<'agent' | 'fresh'> {
    const live = this.need(threadId);
    const thread = live.thread;
    if (running(thread) || thread.status === 'starting' || thread.status === 'working' || thread.requests.length > 0) throw new Error('It is at work: let the turn end, or stop it, before making it shorter');
    if (!thread.entries.some((entry) => entry.kind === 'user')) throw new Error('Nothing was said yet');
    if (thread.handoff !== null) throw new Error('Its next message begins a fresh session already, with the newest of what was said');
    const way = this.compactWay(thread);
    if (way === 'fresh') {
      const name = this.deps.presets().find((preset) => preset.id === thread.presetId)?.name ?? thread.presetId;
      this.endProgram(live);
      this.apply(live, { type: 'session-lost' });
      this.apply(live, { type: 'handoff', from: name });
      this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: `${name} cannot make its context shorter itself: the next message begins a fresh session, with the newest of what was said.` });
      void live.saver.flush();
      return 'fresh';
    }
    await this.begin(live, '/compact', [], 'compact');
    return 'agent';
  }

  private compactWay(thread: AgentThread): 'message' | 'driver' | 'fresh' {
    return compactWay(thread.driver, this.offered(thread.presetId).commands);
  }

  /** A resident's context filled: its program ends, and the next message starts a fresh session with the history. */
  private rotate(live: Live): void {
    const thread = live.thread;
    const full = thread.context ? Math.round((thread.context.used / thread.context.window) * 100) : 0;
    const name = this.deps.presets().find((preset) => preset.id === thread.presetId)?.name ?? thread.presetId;
    this.endProgram(live);
    this.apply(live, { type: 'session-lost' });
    this.apply(live, { type: 'handoff', from: name });
    this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Its context was ${full} % full: the next message begins a fresh session, with the newest of what was said.` });
    void live.saver.flush();
  }

  /** Sets a goal (`/goal`) and starts its first turn now, or after the running turn. Replaces any previous goal. */
  setGoal(threadId: string, text: string): void {
    const live = this.need(threadId);
    const words = text.replace(/\r\n?/g, '\n').trim();
    if (words === '') throw new Error('A goal needs words: what “done” means');
    if (words.length > GOAL_TEXT_MAX) throw new Error(`A goal is ${GOAL_TEXT_MAX} characters at most`);
    this.apply(live, { type: 'goal', goal: { text: words, state: 'working', turns: 0, why: '', since: this.now() } });
    void this.goOn(live);
  }

  /** Pauses, resumes or clears a goal. A resumed goal's next turn starts when the conversation is idle. */
  goal(threadId: string, what: 'pause' | 'resume' | 'clear'): void {
    const live = this.need(threadId);
    const goal = live.thread.goal;
    if (!goal) throw new Error('There is no goal here: /goal and what “done” means sets one');
    if (what === 'clear') return this.apply(live, { type: 'goal', goal: null });
    if (what === 'pause') {
      if (goal.state === 'working') this.apply(live, { type: 'goal', goal: { ...goal, state: 'paused', why: 'Paused' } });
      return;
    }
    if (goal.state === 'met') throw new Error('The goal is met: set another with /goal');
    // Resumed goals get a fresh turn budget.
    this.apply(live, { type: 'goal', goal: { ...goal, state: 'working', turns: 0, why: '' } });
    void this.goOn(live);
  }

  /** Starts the goal's next turn when the conversation is idle and no user message is queued. */
  private async goOn(live: Live): Promise<void> {
    const goal = live.thread.goal;
    const thread = live.thread;
    if (goal?.state !== 'working' || thread.status !== 'idle' || running(thread) || thread.requests.length > 0) return;
    if (thread.queue.some((queued) => queued.after === undefined || queued.after <= this.now())) return;
    const most = this.deps.goalTurns ?? GOAL_TURNS_MAX;
    if (goal.turns >= most) {
      this.apply(live, { type: 'goal', goal: { ...goal, state: 'paused', why: `${most} turns without its being met` } });
      return;
    }
    this.apply(live, { type: 'goal', goal: { ...goal, turns: goal.turns + 1 } });
    await this.begin(live, goalPrompt(goal.text, goal.turns === 0), [], 'goal');
  }

  /** Sends a message of the running turn to the program, starting the program if needed. */
  private async deliver(live: Live, userId: string, text: string, images: string[], compact = false): Promise<void> {
    live.sent = { userId, text };
    const session = await this.session(live);
    if (this.threads.get(live.thread.id) !== live) return;
    if (live.cancelled) {
      this.endProgram(live);
      this.fromDriver(live, { type: 'turn-ended', status: 'interrupted', error: null, usage: null, cost: null, at: this.now() });
      return;
    }
    if (!session) {
      this.fromDriver(live, { type: 'turn-ended', status: 'failed', error: live.problem || 'The agent could not be started', usage: null, cost: null, at: this.now() });
      return;
    }
    // The driver's own compaction call, where it is not a message (Codex).
    if (compact && session.compact) session.compact(userId);
    else session.send(userId, text, await this.loadImages(live, images), false);
    this.restIdle(live);
  }

  /**
   * Checkpoints the folder under the conversation's name. The turn waits only CHECKPOINT_WAIT_MS, but the write is tracked
   * until it ends, because `remove` must drop the checkpoint too.
   */
  private capture(live: Live, name: string): Promise<Checkpoint | null> {
    const work = (this.deps.capture ?? captureCheckpoint)(live.thread.cwd, checkpointRef(live.thread.id, name));
    live.captures.add(work);
    const done = (): void => void live.captures.delete(work);
    work.then(done, done);
    return withTimeout(work, CHECKPOINT_WAIT_MS);
  }

  private async afterTurn(live: Live, turnId: string, status: 'completed' | 'interrupted' | 'failed', quiet = false): Promise<void> {
    const threadId = live.thread.id;
    this.deps.turnEnded?.(live.thread, status);
    const turn = live.thread.turns.find((t) => t.id === turnId);
    if (turn?.before) {
      const kept = await this.capture(live, `${turnId}-a`);
      const files = kept ? (await checkpointFiles(live.thread.cwd, turn.before, kept.commit)).length : null;
      if (this.threads.get(threadId) !== live) return;
      this.apply(live, { type: 'checkpoint', turn: turnId, after: kept?.commit ?? null, files });
    }
    if (this.threads.get(threadId) !== live) return;
    // The checkpoint was slow and a newer turn has started: that turn decides notifications and the queue, not this one.
    if (live.thread.turns.at(-1)?.id !== turnId) return;
    // Token limit reached in this turn: say so before anything queued could start.
    if (overLimit(live.thread)) this.sayLimit(live);
    if (status === 'completed' && shouldRotate(live.thread)) this.rotate(live);
    // A turn the user stopped is no news to them.
    if (status !== 'interrupted' && !this.asleep(live) && !quiet) this.deps.attention?.(live.thread, status === 'failed' ? 'failed' : 'done');
    // The next queued message goes now. After a stopped or failed turn it stays for the user to send or drop.
    // A held message counts only once due.
    const now = this.now();
    const next = live.thread.queue.find((queued) => queued.after === undefined || queued.after <= now);
    // A running goal: a stopped or failed turn pauses it; an answer that says the goal is met ends it.
    const goal = live.thread.goal;
    if (goal?.state === 'working') {
      if (status !== 'completed') {
        this.apply(live, { type: 'goal', goal: { ...goal, state: 'paused', why: status === 'interrupted' ? 'Stopped' : 'Its turn failed' } });
      } else if (goal.turns > 0 && goalMet(this.lastAnswer(live, turnId))) {
        this.apply(live, { type: 'goal', goal: { ...goal, state: 'met', why: '' } });
      }
    }
    if (status === 'completed' && next && live.thread.status === 'idle') {
      this.apply(live, { type: 'queue', queue: live.thread.queue.filter((queued) => queued.id !== next.id) });
      await this.begin(live, next.text, next.images, next.origin, next.from);
      return;
    }
    // No user message is queued: send task reports first, then continue the goal.
    if (status === 'completed' && (await this.sayReports(live))) return;
    if (status === 'completed') await this.goOn(live);
  }

  /**
   * A report from a task this conversation's agent started (`taskReport`). Sent at once when idle, otherwise after the
   * running turn; several waiting reports go as one message. After a stop they wait for a turn that completes.
   */
  report(threadId: string, text: string): void {
    const live = this.threads.get(threadId);
    if (!live || live.thread.settled !== null) return;
    live.reports.push(text);
    void this.sayReports(live);
  }

  private async sayReports(live: Live): Promise<boolean> {
    const thread = live.thread;
    if (live.reports.length === 0 || thread.status !== 'idle' || running(thread) || thread.requests.length > 0) return false;
    const reports = live.reports.splice(0);
    await this.begin(live, taskReports(reports), [], 'report');
    return true;
  }

  /** The agent's last top-level text in a turn (not a sub-agent's). */
  private lastAnswer(live: Live, turnId: string): string {
    const said = live.thread.entries.filter((entry) => entry.kind === 'text' && entry.turn === turnId && entry.parent === null);
    const last = said.at(-1);
    return last?.kind === 'text' ? last.text : '';
  }

  /** Stops the running turn. What the agent did so far stays. */
  interrupt(threadId: string): void {
    const live = this.need(threadId);
    const turn = running(live.thread);
    if (!turn) {
      // Not at the program yet (checkpoint or start in progress): the turn is dropped when it gets there.
      if (live.thread.status === 'starting') live.cancelled = true;
      return;
    }
    if (!live.session) {
      live.cancelled = true;
      return;
    }
    live.session.interrupt();
    if (live.stopTimer) clearTimeout(live.stopTimer);
    live.stopTimer = setTimeout(() => {
      live.stopTimer = null;
      if (running(live.thread)?.id !== turn.id) return;
      this.endProgram(live);
      // Killed mid-turn: mark it cut, as when the program exits by itself.
      this.fromDriver(live, { type: 'turn-ended', status: 'interrupted', error: null, usage: null, cost: null, at: this.now(), cut: true });
    }, STOP_AFTER_MS);
  }

  answer(threadId: string, answer: AgentAnswer): void {
    const live = this.need(threadId);
    if (!live.thread.requests.some((request) => request.id === answer.requestId)) return;
    // A request of Mozel's own is answered here; the agent's program does not know of it.
    if (this.own.has(answer.requestId)) return this.settleOwn(answer.requestId, answer.choice === 'allow' || answer.choice === 'allow-session');
    const request = live.thread.requests.find((r) => r.id === answer.requestId);
    // A plan shown after its turn ended (a provider whose plan is a turn of its own): no turn waits on the answer, and the
    // program may have ended. The answer becomes the next message: build under the given access, or plan again with the
    // user's words.
    if (request?.kind === 'plan' && !running(live.thread) && live.thread.status !== 'starting') {
      live.session?.answer(answer);
      this.apply(live, { type: 'request-gone', id: answer.requestId });
      if (answer.choice === 'allow') {
        const before = live.thread;
        this.apply(live, { type: 'settings', plan: false, ...(answer.access ? { access: answer.access } : {}) });
        if (live.session && (!live.session.setAccess(live.thread.access, false) || live.thread.access !== before.access)) live.restart = true;
        void this.begin(live, PLAN_GO, []).catch((error: unknown) => console.warn('[agent] the plan could not be begun:', error));
      } else if (answer.text?.trim()) {
        void this.send(threadId, { text: answer.text }).catch(() => undefined);
      }
      return;
    }
    if (!live.session) {
      this.apply(live, { type: 'request-gone', id: answer.requestId });
      return;
    }
    // Approval beyond once only where the card offered it: a reach the card lacked, a disabled one, or a locked control is refused.
    const stop = answer.reach ?? (answer.choice === 'allow-session' ? 'conversation' : 'once');
    if (request?.kind === 'permission' && answer.choice !== 'deny' && stop !== 'once' && (answer.reach !== undefined || request.reach) && !stopAllowed(request.reach, stop)) throw new Error('That reach is not offered for this request');
    live.session.answer(answer);
    if (request?.kind === 'permission' && (answer.choice === 'allow' || answer.choice === 'allow-session') && stop !== 'once' && this.deps.approvals && request.reach) {
      const session = live.session;
      const approvals = this.deps.approvals;
      // A keeper program reports what it was told to remember in the answer's reply.
      void (session.sentPermissions ? session.sentPermissions() : Promise.resolve(session.lastSentPermissions?.() ?? []))
        .then((sent) => approvals.gave(live.thread, request, stop, live.env, sent))
        .then((leave) => {
          if (request.entry && this.threads.get(threadId) === live) this.apply(live, { type: 'leave', id: request.entry, leave });
        })
        .catch((error: unknown) => console.warn('[agent] a leave could not be written down:', error));
    }
    // Words with a denial, for a provider whose denial carries none: sent as a user message (steered into the running
    // turn where possible, otherwise after it).
    if (request?.kind !== 'question' && answer.choice === 'deny' && answer.text?.trim() && !this.capabilities(live.thread).refusalWords) {
      void this.send(threadId, { text: answer.text, steer: true }).catch(() => undefined);
    }
    // An approved plan sets the access the agent has from now on.
    if (request?.kind === 'plan' && answer.choice === 'allow') {
      this.apply(live, { type: 'settings', plan: false, ...(answer.access ? { access: answer.access } : {}) });
      // Planned with a separate model: build with the conversation's model.
      if (live.thread.planModel && live.thread.planModel !== live.thread.model && !live.session.setModel(live.thread.model, live.thread.effort)) live.restart = true;
    }
    this.restIdle(live);
  }

  /**
   * Builds a plan the user edited and approved. If its turn has ended, the build starts with the edited words. If a running
   * turn waits on it, it is approved and the edited words go into that turn at once (after it, for an agent that cannot
   * be steered).
   */
  async buildEditedPlan(threadId: string, requestId: string, plan: string, access: AgentAccess | undefined): Promise<void> {
    const live = this.need(threadId);
    const request = live.thread.requests.find((one) => one.id === requestId);
    if (request?.kind !== 'plan') throw new Error('That plan is no longer waiting');
    if (plan.trim() === '') throw new Error('The plan is empty');
    const words = editedPlanWords(plan);
    if (!running(live.thread) && live.thread.status !== 'starting') {
      live.session?.answer({ requestId, choice: 'allow', ...(access ? { access } : {}) });
      this.apply(live, { type: 'request-gone', id: requestId });
      const before = live.thread;
      this.apply(live, { type: 'settings', plan: false, ...(access ? { access } : {}) });
      if (live.session && (!live.session.setAccess(live.thread.access, false) || live.thread.access !== before.access)) live.restart = true;
      if (live.session && live.thread.planModel && live.thread.planModel !== live.thread.model && !live.session.setModel(live.thread.model, live.thread.effort)) live.restart = true;
      await this.begin(live, words, []);
      return;
    }
    this.answer(threadId, { requestId, choice: 'allow', plan, ...(access ? { access } : {}) });
    await this.send(threadId, { text: words, steer: true });
  }

  /** The model used while plan mode is on (null: the build model). */
  setPlanModel(threadId: string, model: string | null): void {
    const live = this.need(threadId);
    this.apply(live, { type: 'settings', planModel: model });
    if (live.session && live.thread.plan && !live.session.setModel(this.modelNow(live.thread), live.thread.effort)) live.restart = true;
  }

  private modelNow(thread: AgentThread): string | null {
    return thread.plan && thread.planModel ? thread.planModel : thread.model;
  }

  // ----- the queue -----

  editQueued(threadId: string, id: string, text: string | null): void {
    const live = this.need(threadId);
    // Another agent's queued message may be removed but not edited: it is sent as that agent's.
    if (text !== null && live.thread.queue.some((q) => q.id === id && q.origin !== undefined)) throw new Error('Another agent’s words are not changed: take them out, or let them go.');
    const queue = text === null ? live.thread.queue.filter((q) => q.id !== id) : live.thread.queue.map((q): QueuedMessage => (q.id === id ? { ...q, text } : q));
    this.apply(live, { type: 'queue', queue });
  }

  /** Sends a queued message now: steered into the running turn where supported, otherwise as a new turn when idle. */
  async sendQueued(threadId: string, id: string): Promise<void> {
    const live = this.need(threadId);
    const queued = live.thread.queue.find((q) => q.id === id);
    if (!queued) return;
    const busy = live.thread.status !== 'idle' && live.thread.status !== 'failed';
    if (busy && !(live.session && running(live.thread) && this.capabilities(live.thread).steer)) return;
    this.apply(live, { type: 'queue', queue: live.thread.queue.filter((q) => q.id !== id) });
    if (busy) {
      const userId = randomUUID();
      this.apply(live, { type: 'user', id: userId, text: queued.text, images: queued.images, at: this.now(), ...(queued.origin ? { origin: queued.origin } : {}), ...(queued.from ? { from: queued.from } : {}) });
      live.session!.send(userId, queued.text, await this.loadImages(live, queued.images), true);
    } else await this.begin(live, queued.text, queued.images, queued.origin, queued.from);
  }

  // ----- settings -----

  /** Changes model, effort, access or plan mode. Applies at once where the program can; otherwise with the next message. */
  configure(threadId: string, patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; mode?: string }): void {
    const live = this.need(threadId);
    const capabilities = this.capabilities(live.thread);
    // One of the agent's own modes: told to a running program (which reports when it is in it); stored for the next one otherwise.
    if (patch.mode !== undefined && this.offered(live.thread.presetId).modes.some((mode) => mode.id === patch.mode)) {
      if (live.session?.setMode) live.session.setMode(patch.mode);
      else this.apply(live, { type: 'mode', mode: patch.mode });
    }
    // A model not in the agent's list is user-named: stored with the preset and offered from then on.
    if (typeof patch.model === 'string' && !this.offered(live.thread.presetId).models.some((model) => model.id === patch.model)) this.nameModel(live.thread.presetId, patch.model);
    const next = {
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
      ...(patch.access !== undefined && capabilities.access.includes(patch.access) ? { access: patch.access } : {}),
      ...(patch.plan !== undefined && capabilities.plan ? { plan: patch.plan } : {}),
    };
    const before = live.thread;
    this.apply(live, { type: 'settings', ...next });
    const after = live.thread;
    if (!live.session || after === before) return;
    let holds = true;
    if (after.access !== before.access || after.plan !== before.plan) holds = live.session.setAccess(after.access, after.plan) && holds;
    if (this.modelNow(after) !== this.modelNow(before) || after.effort !== before.effort) holds = live.session.setModel(this.modelNow(after), after.effort) && holds;
    if (!holds) live.restart = true;
  }

  rename(threadId: string, title: string): void {
    const live = this.threads.get(threadId);
    const next = title.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (live && next !== '') {
      this.apply(live, { type: 'settings', title: next });
      live.session?.kept?.title(next);
    }
  }

  /** The composer's unsent text. Stored, not broadcast. */
  draft(threadId: string, text: string): void {
    const live = this.threads.get(threadId);
    if (!live || live.thread.draft === text) return;
    live.thread = { ...live.thread, draft: text.slice(0, 400_000) };
    this.save(live);
  }

  /** Text stashed from the composer ('' when restored). Stored, not broadcast. */
  stash(threadId: string, text: string): void {
    const live = this.threads.get(threadId);
    if (!live || live.thread.stash === text) return;
    live.thread = { ...live.thread, stash: text.slice(0, 400_000) };
    this.save(live);
  }

  /** Marked unread by the user: its row stays highlighted until it is opened. */
  unsee(threadId: string): void {
    const live = this.threads.get(threadId);
    if (live) this.apply(live, { type: 'unseen' });
  }

  seen(threadId: string): void {
    const live = this.threads.get(threadId);
    if (live) this.apply(live, { type: 'seen' });
  }

  // ----- turn files and rewind -----

  async turnFiles(threadId: string, turnId: string): Promise<Array<{ path: string; status: string }>> {
    const live = this.threads.get(threadId);
    const turn = live?.thread.turns.find((t) => t.id === turnId);
    if (!live || !turn?.before || !turn.after) return [];
    return checkpointFiles(live.thread.cwd, turn.before, turn.after);
  }

  async turnDiff(threadId: string, turnId: string, file: string): Promise<string> {
    const live = this.threads.get(threadId);
    const turn = live?.thread.turns.find((t) => t.id === turnId);
    if (!live || !turn?.before || !turn.after) return '';
    return checkpointDiff(live.thread.cwd, turn.before, turn.after, file);
  }

  /**
   * Rewinds the conversation to before a turn: that turn and all later ones are removed, and the agent is told on its next
   * start. With `files` the folder is restored to its state before that turn too. The turn's first message is returned
   * to the composer.
   */
  async rewind(threadId: string, turnId: string, files: boolean): Promise<RewindResult> {
    const live = this.need(threadId);
    const index = live.thread.turns.findIndex((t) => t.id === turnId);
    const turn = live.thread.turns[index];
    if (!turn) return { ok: false, message: 'That turn is not there any more', text: '' };
    // Files are not restored under an agent writing them: refuse while another conversation works in the same folder.
    const beside = files ? this.sharing(threadId).find((other) => other.status === 'starting' || other.status === 'working' || other.status === 'waiting') : undefined;
    if (beside) return { ok: false, message: `“${beside.title}” is at work in the same folder: stop it before the files go back`, text: '' };
    live.cancelled = true;
    if (live.stopTimer) clearTimeout(live.stopTimer);
    live.stopTimer = null;
    this.endProgram(live);
    if (running(live.thread)) this.apply(live, { type: 'turn-ended', status: 'interrupted', error: null, usage: null, cost: null, at: this.now() });
    else if (live.thread.status === 'starting') this.apply(live, { type: 'status', status: 'idle' });
    let message = '';
    if (files) {
      if (!turn.before) return { ok: false, message: 'There is no checkpoint of the files before this turn', text: '' };
      const restored = await restoreCheckpoint(live.thread.cwd, turn.before, { moveBranch: this.deps.ownsFolder?.(live.thread) === true, undoRef: checkpointRef(threadId, `undo-${this.now()}`) });
      if (!restored.ok) return { ok: false, message: restored.message, text: '' };
      message = restored.message;
    }
    const first = live.thread.entries.find((entry) => entry.turn === turnId && entry.kind === 'user');
    // Keep the removed part aside for a week, so the rewind itself can be undone.
    this.putAside(live.thread, turnId, files);
    if (this.capabilities(live.thread).rewind) {
      // The provider's anchors: the last turn that stays, and the first that goes.
      const keep = live.thread.turns.slice(0, index).reverse().find((t) => t.anchor !== null)?.anchor ?? null;
      this.apply(live, { type: 'rewound', turn: turnId, rewind: { keep, drop: turn.anchor } });
      // No session is left to continue from (the first turn, or a turn before a new session began): the agent starts anew,
      // and if the page shows more history than it will know, a notice says so.
      if (keep === null) {
        this.apply(live, { type: 'session-lost' });
        // The remaining history goes with the next message, as after a hand-over.
        if (index > 0) {
          this.apply(live, { type: 'handoff', from: live.thread.handoff ?? (this.deps.presets().find((p) => p.id === live.thread.presetId)?.name ?? live.thread.presetId) });
          this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: 'A new session from here: what was said before goes with the next message.' });
        }
      }
    } else {
      // An agent that cannot rewind its own memory (an ACP agent without forks): rewind the conversation only, and start a new
      // session with the remaining history sent with the next message.
      this.apply(live, { type: 'rewound', turn: turnId, rewind: { keep: null, drop: null } });
      this.apply(live, { type: 'session-lost' });
      if (index > 0) {
        this.apply(live, { type: 'handoff', from: live.thread.handoff ?? (this.deps.presets().find((p) => p.id === live.thread.presetId)?.name ?? live.thread.presetId) });
        this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: 'This agent cannot be taken back itself: a new session from here, and what was said before goes with the next message.' });
      }
    }
    return { ok: true, message, text: first?.kind === 'user' ? first.text : '' };
  }

  /** Search hits across every conversation, most recently used first. */
  search(query: string, limit = 4): Array<{ threadId: string; title: string; entry: string; line: string }> {
    const found: Array<{ threadId: string; title: string; entry: string; line: string }> = [];
    const threads = [...this.threads.values()].map((live) => live.thread).sort((a, b) => b.updatedAt - a.updatedAt);
    for (const thread of threads) {
      for (const hit of searchSaid(thread, query)) {
        found.push({ threadId: thread.id, title: thread.title, ...hit });
        if (found.length >= limit) return found;
      }
    }
    return found;
  }

  /** Other conversations working in the same folder, a folder inside it, or one containing it. */
  sharing(threadId: string): AgentThread[] {
    const own = this.threads.get(threadId)?.thread;
    if (!own) return [];
    return [...this.threads.values()].map((live) => live.thread).filter((other) => other.id !== threadId && sharesFolder(other.cwd, own.cwd));
  }

  // ----- asides -----

  private putAside(source: AgentThread, turnId: string, files: boolean): void {
    const kept = source.turns.filter((turn) => turn.status !== 'running');
    if (!kept.some((turn) => turn.id === turnId)) return;
    const ids = new Set(kept.map((turn) => turn.id));
    const now = this.now();
    const thread: AgentThread = {
      ...source,
      id: randomUUID(),
      turns: kept,
      entries: source.entries.filter((entry) => ids.has(entry.turn)),
      requests: [],
      queue: [],
      todos: [],
      status: 'idle',
      statusText: '',
      unseen: false,
      draft: '',
      stash: '',
      suggestion: null,
      snooze: null,
      settled: null,
      goal: null,
      // Detached from the agent's session: brought back, it starts a new session with its history sent in the first message.
      sessionRef: null,
      rewind: null,
      handoff: source.handoff ?? (this.deps.presets().find((p) => p.id === source.presetId)?.name ?? source.presetId),
      updatedAt: now,
    };
    const aside: Aside = { id: thread.id, of: source.id, at: now, first: turnId, files, thread };
    this.asides.set(aside.id, aside);
    const file = path.join(this.deps.dir, ASIDE_DIR, `${aside.id}.json`);
    const write: Promise<void> = mkdir(path.dirname(file), { recursive: true })
      .then(() => writeJsonFileAtomic(file, { version: VERSION, of: aside.of, at: aside.at, first: aside.first, files: aside.files, thread }))
      .catch(() => undefined)
      .finally(() => this.asideWrites.delete(write));
    this.asideWrites.add(write);
    // Keep only the newest few per conversation: each is a full copy.
    for (const old of this.asidesOf(source.id).slice(ASIDES_A_THREAD)) this.dropAside(old.id);
    void cp(path.join(this.deps.dir, 'files', source.id), path.join(this.deps.dir, 'files', thread.id), { recursive: true }).catch(() => undefined);
  }

  /** The still-kept asides of a conversation, newest first. */
  asidesOf(threadId: string): Aside[] {
    this.expireAsides();
    return [...this.asides.values()].filter((aside) => aside.of === threadId).sort((a, b) => b.at - a.at);
  }

  aside(asideId: string): Aside | undefined {
    return this.asides.get(asideId);
  }

  /**
   * Restores an aside as a separate conversation (the rewound one stays as it is), titled after what it is, in a new
   * session so its history goes with its first message.
   */
  bringAsideBack(asideId: string): AgentThread | null {
    const aside = this.asides.get(asideId);
    if (!aside) return null;
    this.asides.delete(asideId);
    const now = this.now();
    const live = this.live({ ...aside.thread, title: `Kept · ${aside.thread.title}`.slice(0, 200), updatedAt: now });
    this.threads.set(live.thread.id, live);
    this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Brought back as it was before it went back${aside.files ? ' (the files are as they are now)' : ''}: a new session, and what was said before goes with its first message.` });
    this.save(live);
    this.summaries();
    void rm(path.join(this.deps.dir, ASIDE_DIR, `${asideId}.json`), { force: true }).catch(() => undefined);
    return live.thread;
  }

  dropAside(asideId: string): void {
    if (!this.asides.delete(asideId)) return;
    void rm(path.join(this.deps.dir, ASIDE_DIR, `${asideId}.json`), { force: true }).catch(() => undefined);
    void rm(path.join(this.deps.dir, 'files', asideId), { recursive: true, force: true }).catch(() => undefined);
  }

  private expireAsides(): void {
    const now = this.now();
    for (const aside of [...this.asides.values()]) if (now - aside.at > ASIDE_KEPT_MS) this.dropAside(aside.id);
  }

  /**
   * Forks a new conversation that knows what was said before a turn, in the same folder with the same agent. The source
   * stays as it is. The agent is told when the fork is first written to.
   */
  fork(threadId: string, turnId: string | null, title = ''): AgentThread {
    const live = this.need(threadId);
    const source = live.thread;
    // From a turn: the history before it. From no turn: all history so far (a side conversation).
    const index = turnId === null ? source.turns.length : source.turns.findIndex((t) => t.id === turnId);
    if (index === -1) throw new Error('That turn is not there any more');
    const kept = source.turns.slice(0, index).filter((turn) => turn.status !== 'running');
    const ids = new Set(kept.map((turn) => turn.id));
    const keep = [...kept].reverse().find((turn) => turn.anchor !== null)?.anchor ?? null;
    // With a provider session and an anchor to fork after, the fork knows the turns it shows. An agent that forks only from
    // a session's end qualifies when the fork keeps every turn.
    const forksFromEnd = this.offered(source.presetId).forks === 'latest' && kept.length === source.turns.length;
    const from = (this.capabilities(source).fork || forksFromEnd) && source.sessionRef !== null && keep !== null;
    const now = this.now();
    const thread: AgentThread = {
      ...source,
      id: randomUUID(),
      title: (title.trim() || `Branch · ${source.title}`).slice(0, 200),
      turns: kept,
      entries: source.entries.filter((entry) => ids.has(entry.turn)),
      requests: [],
      queue: [],
      todos: [],
      status: 'idle',
      statusText: '',
      unseen: false,
      draft: '',
      stash: '',
      // A fork does not inherit the source's suggestion or snooze.
      suggestion: null,
      snooze: null,
      settled: null,
      sessionRef: from ? source.sessionRef : null,
      rewind: from ? { keep, drop: source.turns[index]?.anchor ?? null, fork: true } : null,
      // Without a provider fork, the history goes with the first message, named after the source's agent.
      handoff: from || kept.length === 0 ? null : (source.handoff ?? (this.deps.presets().find((p) => p.id === source.presetId)?.name ?? source.presetId)),
      createdAt: now,
      updatedAt: now,
    };
    const branch = this.live(thread);
    this.threads.set(thread.id, branch);
    // Without a provider fork it starts a new session; a notice at the start says so.
    if (!from && kept.length > 0) this.apply(branch, { type: 'notice', id: randomUUID(), level: 'info', text: 'A branch in a new session: what was said before goes with its first message.' });
    void cp(path.join(this.deps.dir, 'files', source.id), path.join(this.deps.dir, 'files', thread.id), { recursive: true }).catch(() => undefined);
    this.save(branch);
    this.summaries();
    return branch.thread;
  }

  /**
   * Restarts the agent's program with the next message, resuming the same session where possible, so instruction files
   * and skill lists are read again. The conversation is unchanged.
   */
  restart(threadId: string): void {
    const live = this.need(threadId);
    if (running(live.thread) || live.thread.status === 'starting') throw new Error('The agent is at work: stop it first, then restart it');
    // With no program, the next message starts one and resumes its session.
    this.endProgram(live);
  }

  /** Starts a new session in the same conversation: the agent forgets the history; the page keeps it. */
  fresh(threadId: string): void {
    const live = this.need(threadId);
    if (running(live.thread) || live.thread.status === 'starting') throw new Error('The agent is at work: stop it first, then begin a new session');
    this.endProgram(live);
    this.apply(live, { type: 'session-lost' });
    if (live.thread.turns.length > 0) this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: 'A new session: the agent goes on from here without what was said before.' });
  }

  // ----- files -----

  /** The conversation's files folder (images, answer attachments). Its agent may read it. */
  filesDir(threadId: string): string {
    return path.join(this.deps.dir, 'files', threadId);
  }

  /**
   * Stores what the user attached to an answer: pasted images and files main already copied in, under answers/ in the
   * conversation's folder. Returns their paths for the answer text.
   */
  async keepAnswerFiles(threadId: string, pictures: readonly IncomingImage[], copied: readonly string[]): Promise<string[]> {
    if (!this.threads.has(threadId)) return [];
    const dir = path.join(this.filesDir(threadId), 'answers');
    const paths: string[] = [];
    for (const [index, picture] of pictures.slice(0, IMAGES_MAX).entries()) {
      const extension = IMAGE_TYPES[picture.mediaType];
      if (!extension || typeof picture.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(picture.data)) continue;
      const bytes = Buffer.from(picture.data, 'base64');
      if (bytes.length === 0 || bytes.length > IMAGE_MAX_BYTES) continue;
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${randomUUID().slice(0, 8)}-picture-${index + 1}.${extension}`);
      await writeFile(file, bytes, { mode: 0o600 });
      paths.push(file);
    }
    // Accept only copies inside this conversation's answers folder.
    for (const file of copied) if (path.dirname(file) === dir) paths.push(file);
    return paths;
  }

  private async keepImages(live: Live, images: IncomingImage[]): Promise<string[]> {
    if (images.length === 0 || !this.capabilities(live.thread).images) return [];
    const dir = path.join(this.deps.dir, 'files', live.thread.id);
    const names: string[] = [];
    for (const image of images.slice(0, IMAGES_MAX)) {
      const extension = IMAGE_TYPES[image.mediaType];
      if (!extension || typeof image.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(image.data)) continue;
      const bytes = Buffer.from(image.data, 'base64');
      if (bytes.length === 0 || bytes.length > IMAGE_MAX_BYTES) continue;
      await mkdir(dir, { recursive: true });
      const name = `${randomUUID()}.${extension}`;
      await writeFile(path.join(dir, name), bytes, { mode: 0o600 });
      names.push(name);
    }
    return names;
  }

  private async loadImages(live: Live, names: readonly string[]): Promise<AgentImage[]> {
    const out: AgentImage[] = [];
    for (const name of names) {
      const image = await this.image(live.thread.id, name);
      if (image) out.push({ path: path.join(this.deps.dir, 'files', live.thread.id, name), ...image });
    }
    return out;
  }

  async image(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null> {
    if (!this.threads.has(threadId) || !IMAGE_NAME.test(name)) return null;
    const extension = name.split('.').pop() ?? '';
    const mediaType = Object.entries(IMAGE_TYPES).find(([, ext]) => ext === extension)?.[0];
    const bytes = await readFile(path.join(this.deps.dir, 'files', threadId, name)).catch(() => null);
    return mediaType && bytes ? { mediaType, data: bytes.toString('base64') } : null;
  }

  // ----- provider catalogs -----

  /**
   * Some agents report their catalog in pieces (the handshake gives the version, a session the commands and modes). A piece
   * that lists nothing of a kind keeps what was known of that kind.
   */
  private keepCatalog(presetId: string, catalog: AgentCatalog): void {
    const known = this.catalogs.get(presetId) ?? EMPTY_CATALOG;
    this.catalogs.set(presetId, {
      models: catalog.models.length > 0 ? catalog.models : known.models,
      commands: catalog.commands.length > 0 ? catalog.commands : known.commands,
      modes: catalog.modes.length > 0 ? catalog.modes : known.modes,
      version: catalog.version ?? known.version,
      // Sent with every handshake, so the latest wins (an updated agent may no longer fork).
      forks: catalog.forks !== undefined ? catalog.forks : (known.forks ?? null),
    });
    this.saveCatalogs();
  }

  private saveCatalogs(): void {
    this.catalogSaver.schedule(() => writeJsonFileAtomic(path.join(this.deps.dir, 'catalog.json'), { version: VERSION, presets: Object.fromEntries(this.catalogs), named: Object.fromEntries(this.named) }));
  }

  /** The models each preset is known to offer, from its conversations so far and the user-named ones. */
  knownModels(): Array<{ presetId: string; models: AgentModel[] }> {
    const ids = new Set([...this.catalogs.keys(), ...this.named.keys()]);
    return [...ids].map((presetId) => ({ presetId, models: this.offered(presetId).models })).filter((known) => known.models.length > 0);
  }

  /** A preset's catalog with user-named models after the agent's own. */
  private offered(presetId: string, catalog: AgentCatalog = this.catalogs.get(presetId) ?? EMPTY_CATALOG): AgentCatalog {
    const own = new Set(catalog.models.map((model) => model.id));
    const named = (this.named.get(presetId) ?? []).filter((model) => !own.has(model));
    return named.length === 0 ? catalog : { ...catalog, models: [...catalog.models, ...named.map((model) => ({ id: model, name: model, says: 'A model you named', efforts: [] }))] };
  }

  private nameModel(presetId: string, model: string): void {
    if (!MODEL_NAME.test(model)) throw new Error('That is not a name a model can have');
    const named = this.named.get(presetId) ?? [];
    if (named.includes(model)) return;
    // Newest first; the oldest drops past NAMED_MAX.
    this.named.set(presetId, [model, ...named].slice(0, NAMED_MAX));
    this.saveCatalogs();
  }

  forgetModel(presetId: string, model: string): void {
    const named = this.named.get(presetId) ?? [];
    if (!named.includes(model)) return;
    this.named.set(presetId, named.filter((entry) => entry !== model));
    this.saveCatalogs();
  }

  /** A preset's models and commands: the last known catalog at once, refreshed once per run. */
  async catalog(presetId: string): Promise<AgentCatalog> {
    const known = this.catalogs.has(presetId) ? this.offered(presetId) : undefined;
    // While programs may not start, no program is asked: the last catalog stands.
    if (this.deps.refuse?.()) return known ?? this.offered(presetId);
    const asked = this.asking.get(presetId);
    if (asked) return known ?? asked;
    const ask = (async (): Promise<AgentCatalog> => {
      const preset = this.deps.presets().find((p) => p.id === presetId);
      const kind = preset ? driverOf(preset) : null;
      const driver = kind ? this.deps.drivers[kind] : undefined;
      const program = preset && driver ? await this.deps.find(preset.command) : null;
      if (!preset || !driver || !program) return known ?? this.offered(presetId);
      // Run in the profile folder so no project's settings or instructions are read.
      await mkdir(this.deps.dir, { recursive: true });
      const catalog = await driver.catalog({ program, args: preset.args, cwd: this.deps.dir, env: await this.deps.environment() });
      if (catalog.models.length > 0 || catalog.commands.length > 0 || catalog.version) this.keepCatalog(presetId, catalog);
      return this.offered(presetId, this.catalogs.get(presetId) ?? catalog);
    })();
    this.asking.set(presetId, ask);
    return known ?? ask;
  }

  async installed(presetId: string): Promise<boolean> {
    const preset = this.deps.presets().find((p) => p.id === presetId);
    return preset ? (await this.deps.find(preset.command)) !== null : false;
  }

  // ----- removal -----

  /** Removes a conversation for good: ends its program, removes its file, images and checkpoints. */
  async remove(threadId: string): Promise<void> {
    const live = this.threads.get(threadId);
    if (!live) return;
    this.clearTimers(live);
    if (live.bufferTimer) clearTimeout(live.bufferTimer);
    live.buffer = null;
    live.cancelled = true;
    this.endProgram(live);
    this.threads.delete(threadId);
    await live.saver.flush();
    await rm(path.join(this.deps.dir, `${threadId}.json`), { force: true }).catch(() => undefined);
    await rm(path.join(this.deps.dir, 'files', threadId), { recursive: true, force: true }).catch(() => undefined);
    // A checkpoint still being written (the turn just ended) would land after the others were dropped and stay forever:
    // wait for it, up to CHECKPOINT_WAIT_MS.
    if (live.captures.size > 0) await withTimeout(Promise.allSettled([...live.captures]), CHECKPOINT_WAIT_MS);
    await dropCheckpoints(live.thread.cwd, threadId).catch(() => undefined);
    for (const aside of [...this.asides.values()]) if (aside.of === threadId) this.dropAside(aside.id);
    this.summaries();
  }

  private need(threadId: string): Live {
    const live = this.threads.get(threadId);
    if (!live) throw new Error('Unknown conversation');
    return live;
  }
}

function catalogFromRecord(raw: unknown): AgentCatalog | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
  const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)) : []);
  return {
    models: list(r['models'])
      .filter((model) => typeof model['id'] === 'string' && model['id'] !== '')
      .slice(0, 200)
      .map((model) => ({ id: text(model['id'], 200), name: text(model['name'], 200), says: text(model['says'], 1000), efforts: (Array.isArray(model['efforts']) ? model['efforts'] : []).filter((e): e is string => typeof e === 'string').slice(0, 12) })),
    commands: list(r['commands'])
      .filter((command) => typeof command['name'] === 'string' && command['name'] !== '')
      .slice(0, 500)
      .map((command) => ({ name: text(command['name'], 200), says: text(command['says'], 2000), hint: text(command['hint'], 400) })),
    modes: list(r['modes'])
      .filter((mode) => typeof mode['id'] === 'string' && mode['id'] !== '')
      .slice(0, 50)
      .map((mode) => ({ id: text(mode['id'], 200), name: text(mode['name'], 200) || text(mode['id'], 200), says: text(mode['says'], 1000) })),
    version: typeof r['version'] === 'string' ? r['version'].slice(0, 64) : null,
    forks: r['forks'] === 'message' || r['forks'] === 'latest' ? r['forks'] : null,
  };
}
