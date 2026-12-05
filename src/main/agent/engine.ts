// The engine: every conversation with an agent that Mozel keeps (docs/decisions/0007-agent-ui.md).
//
// A thread is the model of shared/agent.ts; this file owns the list of them, keeps each in a
// file of its own in the profile, starts and ends the provider's program through a driver, and
// carries out what the page asks for: a message (sent, queued or put into the running turn),
// a stop, an answer to a request, another model or another leave, a turn taken back.
//
// It knows nothing of windows, tabs or tasks. What it tells goes out through three functions it
// is given (`event`, `changed`, `attention`), so that a whole conversation can be run in a test
// against a stand-in program.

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

/** The file that names the conversations the last quit cut off (beside the conversations' own files). */
const GO_ON_FILE = 'go-on.json';
/** The folder of the conversations' locks, one writer each (main/agent/writer-lock.ts), beside their files. */
const LOCKS_DIR = 'locks';

/** A preset as the engine needs it (the settings' `AgentPreset`). */
export interface EnginePreset {
  id: string;
  name: string;
  command: string;
  args: string[];
  driver?: PresetDriver | undefined;
  /** Its profile: what a conversation with it starts with where nothing else is chosen. */
  model?: string | undefined;
  access?: AgentAccess | undefined;
  plan?: boolean | undefined;
}

export interface EngineDeps {
  /** The folder in the profile where threads are kept, one file each. */
  dir: string;
  presets: () => EnginePreset[];
  drivers: Partial<Record<AgentThread['driver'], AgentDriver>>;
  /**
   * Why no agent's program may be started now, in words; null when one may. Given, nothing of a driver is started: not
   * a session (the turn fails with these words) and not a catalog (the list last heard is kept). Mozel's AI goes only
   * through the host the user chose (docs/SECURITY.md, "AI only through a host"; decision 0015).
   */
  refuse?: () => string | null;
  /** The environment agent programs are started in (the user's shell's). */
  environment: () => Promise<Record<string, string>>;
  /** What a conversation's program is started with besides: its preset's variables, its task's (MOZEL_*). */
  extraEnv?: (threadId: string, presetId: string) => Record<string, string> | Promise<Record<string, string>>;
  /** The file a command name stands for; null when there is none. */
  find: (command: string) => Promise<string | null>;
  /** The thread's folder is its alone (a worktree made for it): taking a turn back may move its branch. */
  ownsFolder?: (thread: AgentThread) => boolean;
  /** One event of one thread, numbered, for the pages that show it. */
  event: (threadId: string, seq: number, event: AgentEvent) => void;
  /** The summaries, when what the rest of the window shows of a thread changed. */
  changed: (summaries: ThreadSummary[]) => void;
  /** Something the user should hear of when they are looking elsewhere. */
  attention?: (thread: AgentThread, why: 'request' | 'done' | 'failed') => void;
  now?: () => number;
  /** How long a program with nothing to do is kept before it is ended; it is resumed when needed. */
  idleMs?: number;
  /** How a checkpoint is taken (`captureCheckpoint` unless a test gives one that takes its time). */
  capture?: (cwd: string, ref: string) => Promise<Checkpoint | null>;
  /** Whether the user wants a provider's guess at their next message (asked each time a program is started). */
  suggest?: () => boolean;
  /** Where an agent of this conversation may ask for a task to be started, when it may (asked each time a program is started). */
  door?: (threadId: string) => { url: string; token: string } | null;
  /** How many turns a goal is given before it is paused (tests give fewer). */
  goalTurns?: number;
  /** Whether agents' programs go at a lower priority (asked each time a program is started). */
  gentle?: () => boolean;
  /** A turn of a conversation ended, however it ended (for the reports to the agent that started its task). */
  turnEnded?: (thread: AgentThread, status: 'completed' | 'interrupted' | 'failed') => void;
  /** What a conversation's agent is told besides its own instructions when its program starts (a resident's own words). */
  instructions?: (thread: AgentThread) => string | null;
  /**
   * What goes with the user's own words when a turn of theirs begins, unseen in the conversation (a page's conversation
   * is told the page: main/page-chat.ts), and the small line the conversation shows above the words for it. Null: nothing.
   */
  turnContext?: (thread: AgentThread) => Promise<{ context: string; notice: string } | null>;
  /** A program reported its plan's usage (the account's, not the conversation's). */
  usage?: (driver: AgentDriverId, report: UsageReport) => void;
  /** A program reported the commands it runs in the background (all of them; main/agent/behind.ts shows them). */
  background?: (threadId: string, tasks: AgentBackgroundTask[]) => void;
  /** Something the program started still runs (a server the user may be using): it is not put to rest, which would end it. */
  holds?: (threadId: string) => boolean;
  /** How a git lock a stopped run left in a conversation's folder is moved aside (`tidyIndexLock` unless a test gives one). */
  tidyIndexLock?: (cwd: string) => Promise<MovedLock | null>;
  /** How far an approval may reach, what was allowed beyond once, and Mozel's own rules for Codex (main/approvals.ts). Without it every request is Allow and Deny alone. */
  approvals?: Approvals;
}

export interface NewThread {
  presetId: string;
  cwd: string;
  title: string;
  access?: AgentAccess | undefined;
  plan?: boolean | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
}

/** A picture as the page hands it over. */
export interface IncomingImage {
  mediaType: string;
  /** Base64. */
  data: string;
}

export interface ThreadView {
  thread: AgentThread;
  /** The number of the last event that is already in `thread`: later ones are applied on top. */
  seq: number;
  capabilities: AgentCapabilities;
  catalog: AgentCatalog;
  /** The preset's name, for the head of the conversation. */
  agent: string;
}

export interface RewindResult {
  ok: boolean;
  message: string;
  /** What the first message of the turn said, to be written again. */
  text: string;
}

interface Live {
  thread: AgentThread;
  seq: number;
  session: DriverSession | null;
  /** The process of its program while one runs (its lock names it: main/agent/writer-lock.ts). */
  pid: number | null;
  /** The first message of the turn as the program was given it (with Mozel's words before it), to be given again whole. */
  sent: { userId: string; text: string } | null;
  /** Counts the programs started for it: what an older one still says is dropped. */
  generation: number;
  /** What was chosen needs the program started again before the next turn. */
  restart: boolean;
  /** The user stopped a turn that had not reached the program yet. */
  cancelled: boolean;
  buffer: Extract<AgentEvent, { type: 'text' | 'thinking' | 'tool-output' }> | null;
  bufferTimer: NodeJS.Timeout | null;
  stopTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  /** Wakes the conversation when the first message that is held for a time is due. */
  holdTimer: NodeJS.Timeout | null;
  saver: DebouncedSaver;
  /** Why the program could not be started, for the turn that fails on it. */
  problem: string;
  /** The checkpoints that are being written right now. A conversation that is let go waits for them, so that they go with it. */
  captures: Set<Promise<unknown>>;
  /** What the tasks its agent started did, waiting to be said to it when it rests (in memory: a quit lets them go). */
  reports: string[];
  /** The environment its program was last started with (which settings files its agent reads). */
  env: Record<string, string>;
  /** Permission requests whose slider is being worked out (the settings files are read): gone before that ends, they are dropped. */
  weighing: Set<string>;
}

const VERSION = 1;
const NO_CAPABILITIES: AgentCapabilities = { steer: false, images: false, rewind: false, plan: false, access: ['supervised'], refusalWords: false, fork: false };
const IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const IMAGE_NAME = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGES_MAX = 8;
/** Streamed words are handed to the page in bursts, not one message a word. */
const BURST_MS = 30;
/** A program that does not end its turn when asked is ended itself after this. */
const STOP_AFTER_MS = 5_000;
/** How long a request of Mozel's own waits for the user before it is answered no. */
const OWN_ASK_MS = 10 * 60_000;
/** What a model the user names may be called: an id as providers write them, with no blank in it. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/;
/** How many models a user names for one preset are kept. */
const NAMED_MAX = 12;
/** A checkpoint that takes longer than this is done without: the turn must not wait for it. */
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

/** True when one folder is the other, lies in it or holds it: files put back in one are put back for both. */
export function sharesFolder(a: string, b: string): boolean {
  const within = (child: string, parent: string): boolean => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  return within(a, b) || within(b, a);
}

/**
 * What a conversation was before it went back to an earlier turn: the whole of it, put aside in a file of its own
 * (`aside/` beside the conversations). It is no conversation while it lies there: no list names it and no program
 * runs for it. Brought back, it is one again, under its own id; after a week it is let go.
 */
export interface Aside {
  id: string;
  /** The conversation that went back. */
  of: string;
  at: number;
  /** The first turn that went: where the conversation went back to. */
  first: string;
  /** The files went back with it. */
  files: boolean;
  thread: AgentThread;
}

const ASIDE_DIR = 'aside';
/** How many are kept of one conversation. */
const ASIDES_A_THREAD = 8;

export class AgentEngine {
  private readonly threads = new Map<string, Live>();
  private readonly asides = new Map<string, Aside>();
  /** What is being written of them right now: a quit waits for it. */
  private readonly asideWrites = new Set<Promise<void>>();
  private readonly catalogs = new Map<string, AgentCatalog>();
  /** The models the user named themselves, a preset: offered beside the agent's own list from then on. */
  private readonly named = new Map<string, string[]>();
  private readonly asking = new Map<string, Promise<AgentCatalog>>();
  private readonly deps: EngineDeps;
  private readonly now: () => number;
  private summaryTimer: NodeJS.Timeout | null = null;
  private readonly catalogSaver = new DebouncedSaver(500);
  /** One writer a conversation: the file that names its program from its start to its end. */
  private readonly writers: WriterLocks;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.writers = new WriterLocks(path.join(deps.dir, LOCKS_DIR));
  }

  // ----- the list ---------------------------------------------------------------------------

  async load(): Promise<void> {
    const names = await readdir(this.deps.dir).catch(() => [] as string[]);
    for (const name of names) {
      if (!/^[A-Za-z0-9-]+\.json$/.test(name) || name === 'catalog.json' || name === GO_ON_FILE) continue;
      const raw = await readJsonFile(path.join(this.deps.dir, name));
      const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['thread'] : null;
      // A conversation whose program ran in Mozel's keeper (docs/decisions/0012-agent-keeper.md): read as it stood, its
      // turn still at work and its requests waiting, and its run taken up again from the last event the file holds.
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
    // A message that was held for a time when the app was closed is still held, or is due now.
    for (const live of this.threads.values()) this.arm(live);
    // What was put aside when a conversation went back, as long as it is kept.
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

  /** The thread as it stands, for a page that begins to show it. */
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
    // What the driver can do for every agent, and what this agent's program said it can once it ran (words into a running turn).
    const said = { ...(this.driver(thread)?.capabilities ?? NO_CAPABILITIES), ...(this.threads.get(thread.id)?.session?.can?.() ?? {}) };
    // An agent that makes a session of its own from any message of another (Claude's adapter) is taken back and branched there.
    const own = this.offered(thread.presetId).forks === 'message' ? { ...said, rewind: true, fork: true } : said;
    // An agent with a mode of its own that plans can be told to plan first, whatever its driver says in general.
    return own.plan || !this.offered(thread.presetId).modes.some((mode) => isPlanMode(mode.id)) ? own : { ...own, plan: true };
  }

  /** A new, empty conversation. Nothing is started until its first message. */
  create(init: NewThread): AgentThread {
    const preset = this.deps.presets().find((p) => p.id === init.presetId);
    const driver = preset ? driverOf(preset) : null;
    if (!preset || !driver || !this.deps.drivers[driver]) throw new Error('This preset has no conversation of Mozel’s own: it runs in a terminal');
    if (!path.isAbsolute(init.cwd)) throw new Error('That folder is not there');
    const capabilities = this.deps.drivers[driver].capabilities;
    // What the caller leaves out comes from the preset's profile; what it gives stands.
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

  // ----- telling ----------------------------------------------------------------------------

  private apply(live: Live, raw: AgentEvent): void {
    // What a command that prints secrets printed goes no further than here: not drawn, not kept, not sent to the page.
    const event = withheldEvent(live.thread, raw);
    const next = reduceThread(live.thread, event, this.now());
    if (next === live.thread) return;
    live.thread = next;
    this.emit(live, event);
    this.save(live);
    this.summaries();
    if (event.type === 'queue') this.arm(live);
  }

  // ----- messages held for a time ---------------------------------------------------------------

  /** Sets the one timer of a conversation to the first held message that is not due yet. */
  private arm(live: Live): void {
    if (live.holdTimer) clearTimeout(live.holdTimer);
    live.holdTimer = null;
    const now = this.now();
    // (The time a sleeping conversation wakes at is one of the times the timer is set to.)
    const times = [...live.thread.queue.map((queued) => queued.after), live.thread.snooze ?? undefined].filter((after): after is number => after !== undefined);
    if (times.length === 0) return;
    const first = Math.min(...times);
    // A timer cannot be set further ahead than 24 days: it wakes earlier and is set again.
    live.holdTimer = setTimeout(() => {
      live.holdTimer = null;
      void this.due(live).catch((error: unknown) => console.warn('[agent] a held message could not be sent:', error));
    }, Math.min(Math.max(0, first - now), 2 ** 31 - 1));
    live.holdTimer.unref();
  }

  /**
   * The time of a held message has come. At rest it begins a turn; while a turn runs it has
   * become a message that waits its turn like any other, and goes when that turn has ended well.
   */
  private async due(live: Live): Promise<void> {
    if (this.threads.get(live.thread.id) !== live) return;
    const now = this.now();
    // A conversation that slept until now wakes: what it would have said meanwhile is said now.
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
      // A run in the keeper: where the conversation stands in it goes in the same write as the thread, and the keeper is
      // told once it is on disk (what is acknowledged and ended may go).
      const kept = live.session?.kept;
      const mark = kept ? { run: kept.run, n: kept.n() } : null;
      return writeJsonFileAtomic(file, { version: VERSION, thread: live.thread, ...(mark ? { kept: mark } : {}) }).then(() => {
        if (mark && kept) kept.saved(mark.n);
      });
    });
  }

  /**
   * Takes up a run of the keeper that went on while Mozel was closed: its session is the kept one, and what the run
   * said meanwhile comes now, from the last event the file holds (nothing is said of it to the user again).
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

  /** What the program says now was told while Mozel was closed: the keeper said it to the user already. */
  private quiet(live: Live): boolean {
    return live.session?.kept?.replaying() === true;
  }

  private summaries(): void {
    if (this.summaryTimer) return;
    this.summaryTimer = setTimeout(() => {
      this.summaryTimer = null;
      const list = this.list();
      // Told only when what a row, a mark or a strip shows of a conversation changed: not at every word that streams
      // (the sidebar draws its rows again when it is told, and a row that is drawn again under a press loses the click).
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

  /** The process of a conversation's program while it runs; null when none runs. */
  pid(threadId: string): number | null {
    return this.threads.get(threadId)?.session?.pid?.() ?? null;
  }

  /**
   * One of the agent's other settings (Fast mode, a persona) set to a value it offers: told to the program that runs, which
   * says it back; kept on the conversation for the next program otherwise.
   */
  setOption(threadId: string, id: string, value: string | boolean): void {
    const live = this.need(threadId);
    const option = live.thread.options.find((entry) => entry.id === id);
    if (!option || (option.kind === 'boolean' ? typeof value !== 'boolean' : typeof value !== 'string' || !option.values.some((entry) => entry.value === value))) throw new Error('The agent does not offer that');
    if (live.session?.setOption?.(id, value)) return;
    this.apply(live, { type: 'options', options: live.thread.options.map((entry) => (entry.id === id ? { ...entry, value } : entry)) });
  }

  /** Asks a conversation's agent to stop one helper agent, by the call that started it; the turn goes on. */
  stopHelper(threadId: string, callId: string): void {
    if (!(this.threads.get(threadId)?.session?.stopHelper?.(callId) ?? false)) throw new Error('This helper cannot be stopped alone now: stop the whole turn instead');
  }

  /** Asks a conversation's agent to end a command it runs in the background; false when it cannot be asked. */
  stopTask(threadId: string, taskId: string): boolean {
    return this.threads.get(threadId)?.session?.stopTask?.(taskId) ?? false;
  }

  /** The end of what such a command printed, as its agent can tell; null when it cannot. */
  async taskOutput(threadId: string, taskId: string): Promise<OutputTail | null> {
    return (await this.threads.get(threadId)?.session?.taskOutput?.(taskId)) ?? null;
  }

  /** Asks a conversation's program for the plan's usage again (its meter's detail was opened); false where none runs or it was asked a moment ago. */
  askUsage(threadId: string, press: boolean): boolean {
    return this.threads.get(threadId)?.session?.askUsage?.(press) ?? false;
  }

  /** The conversations whose agent is in the middle of a turn: what quitting now cuts off. */
  working(): string[] {
    return [...this.threads.values()].filter((live) => live.thread.turns.some((turn) => turn.status === 'running')).map((live) => live.thread.id);
  }

  /**
   * The conversations a quit cut off, named in a file the app reads when it opens again (Claude Code's and Conductor's
   * going on after a restart): only a quit Mozel saw writes it, so a crash leaves each one waiting for Go on.
   */
  private async noteCutOff(ids: readonly string[]): Promise<void> {
    const file = path.join(this.deps.dir, GO_ON_FILE);
    if (ids.length === 0) return void (await rm(file, { force: true }).catch(() => undefined));
    await mkdir(this.deps.dir, { recursive: true }).catch(() => undefined);
    await writeJsonFileAtomic(file, { version: 1, at: this.now(), threads: ids }).catch(() => undefined);
  }

  /**
   * The conversations the last quit cut off, each told why and asked to go on (the file is read once, then removed).
   * Only one whose last turn is still the one that was cut off goes on: one the user wrote to since stays as it is.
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

  /** The run of Mozel's keeper a conversation's session is; null when its program is Mozel's own, or none runs. */
  keptRun(threadId: string): string | null {
    return this.threads.get(threadId)?.session?.kept?.run ?? null;
  }

  /** The conversations a quit cuts off: those in the middle of a turn whose program is Mozel's own (not the keeper's). */
  cutByQuit(): string[] {
    return this.working().filter((id) => !this.threads.get(id)?.session?.kept);
  }

  /**
   * Ends every program and writes what is not written yet: the app is about to go. A program that runs in Mozel's keeper
   * goes on (its conversation's file says where it stands), unless `stopKept` (Quit and Stop Agents).
   */
  async shutdown(options: { stopKept?: boolean } = {}): Promise<void> {
    const stopKept = options.stopKept === true;
    await this.noteCutOff(stopKept ? this.working() : this.cutByQuit());
    const ending: Array<Promise<void>> = [];
    for (const live of this.threads.values()) {
      this.clearTimers(live);
      this.flushBuffer(live);
      if (live.session?.kept && !stopKept) {
        // Written as it stands, its run's mark with it: the keeper holds the program.
        this.save(live);
        continue;
      }
      live.generation += 1;
      const session: (DriverSession & { stopAndWait?: () => Promise<void> }) | null = live.session;
      if (session?.kept && session.stopAndWait) ending.push(session.stopAndWait());
      else session?.stop();
      live.session = null;
      // Its run's mark leaves the file: the next start finds the turn cut off by the quit, as one of Mozel's own.
      if (session?.kept) this.save(live);
      // (Its lock goes once its process has; a program still there when Mozel has gone is stopped by the next start.)
      this.released(live);
    }
    await Promise.all(ending);
    await this.flush();
  }

  /** The program of a conversation ended, or was asked to: its lock goes once its process has gone. */
  private released(live: Live): void {
    const pid = live.pid;
    live.pid = null;
    if (pid !== null) void this.writers.release(live.thread.id, pid).catch(() => undefined);
  }

  /**
   * Before a turn begins: a program a lock names for this conversation that still runs is stopped (one writer); after
   * a turn that was cut off, or a program Mozel never saw end (a lock another run left, or one that had to be stopped),
   * the git lock such a run may have left in the folder is moved aside when nothing uses it (main/agent/index-lock.ts).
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

  // ----- the program ------------------------------------------------------------------------

  /**
   * The program a conversation's agent runs as, for a run of its own beside the conversation (a review guide): its
   * driver, its file and arguments, the environment it is started in, and the model the conversation chose. Null when
   * its preset is gone or its program is not found.
   */
  async programOf(threadId: string): Promise<{ driver: AgentDriverId; program: string; args: string[]; env: Record<string, string>; model: string | null } | null> {
    const thread = this.threads.get(threadId)?.thread;
    const preset = thread ? this.deps.presets().find((p) => p.id === thread.presetId) : undefined;
    if (!thread || !preset) return null;
    const program = await this.deps.find(preset.command);
    if (!program) return null;
    return { driver: thread.driver, program, args: preset.args, env: { ...(await this.deps.environment()), ...((await this.deps.extraEnv?.(threadId, preset.id)) ?? {}) }, model: thread.model };
  }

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
    // The conversation's own folder of files is there before the program is told it may read it.
    await mkdir(this.filesDir(thread.id), { recursive: true }).catch(() => undefined);
    // One writer: a program its lock names that still runs (one a Mozel left that crashed, one still on its way out
    // after it was ended) is stopped before another is started in the same folder (main/agent/writer-lock.ts).
    await this.writers.clear(thread.id, null).catch(() => undefined);
    // Stopped, or removed, while the two were looked up.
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
    // A run in Mozel's keeper: its `run.json` is its lock, and its mark goes on disk at once (a crash a moment later
    // finds the run to take up again).
    if (live.session.kept) {
      this.save(live);
      void live.saver.flush();
      return live.session;
    }
    // Written down at once, before anything else happens: a crash a moment later finds it.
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
    // Its run's mark leaves the file with it.
    if (kept) this.save(live);
  }

  /** Requests of Mozel's own put to the user in a conversation's card (an upload from a lent tab), with what answers them. */
  private readonly own = new Map<string, { threadId: string; settle: (allowed: boolean) => void; timer: NodeJS.Timeout }>();

  /**
   * Asks the user in the conversation's own card, as the agent's requests are asked, with Allow and Deny; true when
   * allowed. What asks is a call of the turn that runs: the turn's end, the program's end, or ten minutes without an
   * answer answer no.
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

  /** Every request of Mozel's own in a conversation, answered no (its turn or its program has ended). */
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
    // A turn the agent's program begins by itself: Claude Code does when a helper it ran behind ends while no turn is
    // under way (shared/agent-claude.ts `ownTurn`). Opened as Mozel opens one, and written at once; it ends as any turn
    // does. While a turn of Mozel's runs, or one is being begun, what the program says goes into that one instead.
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
      // The end of a turn is written at once, not a moment later: it is what a restart must find.
      void live.saver.flush();
      if (turn) void this.afterTurn(live, turn.id, event.status, this.quiet(live));
      return;
    }
    // A permission request is weighed first (its slider; a rule Mozel keeps may answer it): shown when that is done.
    if (event.type === 'request' && event.request.kind === 'permission' && this.deps.approvals) {
      live.weighing.add(event.request.id);
      void this.weigh(live, event.request).catch((error: unknown) => console.warn('[agent] a request could not be weighed:', error));
      return;
    }
    if (event.type === 'request-gone' && live.weighing.delete(event.id)) return;
    this.apply(live, event);
    // A command the agent begins is written at once (not a moment later): if Mozel stops now, the next run knows what
    // was under way, and tells the agent (shared/cut-turn.ts).
    if (event.type === 'tool' && event.tool === 'command') void live.saver.flush();
    if (event.type === 'request' && !this.asleep(live) && !this.quiet(live)) this.deps.attention?.(live.thread, 'request');
  }

  /**
   * A permission request before it is shown: a rule Mozel keeps for the project (Codex) answers it by itself and leaves
   * a receipt under the call; otherwise its slider is worked out (the settings files are read for refusals) and the
   * request is shown with it. One that went away meanwhile (the turn ended) is dropped.
   */
  private async weigh(live: Live, request: Extract<AgentRequest, { kind: 'permission' }>): Promise<void> {
    const approvals = this.deps.approvals!;
    const generation = live.generation;
    // After the driver's own turn: it notes the request as waiting only once its emit has returned, and an answer given
    // inside that emit would find nothing to answer.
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

  /** Takes back a leave given beyond once (its receipt's Undo, Agent setup's Forget): the live program is told where it must be. */
  async undoLeave(leaveId: string): Promise<void> {
    const approvals = this.deps.approvals;
    if (!approvals) throw new Error('Nothing is kept of approvals here');
    const undone = await approvals.undo(leaveId);
    if (!undone) throw new Error('That leave is no longer here');
    const live = this.threads.get(undone.leave.threadId);
    if (!live) return;
    if (undone.tell?.kind === 'claude-session') live.session?.forgetLeave?.(undone.tell.updates);
    // Every receipt of this leave in the conversation says it is taken back (a rule of Mozel's may have answered several calls).
    for (const entry of live.thread.entries) if (entry.kind === 'tool' && entry.leave?.id === leaveId && !entry.leave.undone) this.apply(live, { type: 'leave', id: entry.id, leave: { ...entry.leave, undone: true } });
  }

  /** Put to sleep and not woken yet: nothing is said of it until then. */
  private asleep(live: Live): boolean {
    return live.thread.snooze !== null && live.thread.snooze > this.now();
  }

  /** Puts a conversation to sleep until a time, or wakes it (null). What it would have said meanwhile is said when it wakes. */
  snooze(threadId: string, until: number | null): void {
    const live = this.need(threadId);
    const now = this.now();
    this.apply(live, { type: 'snooze', until: until !== null && until > now ? Math.min(until, now + HOLD_MAX_MS) : null });
    this.arm(live);
  }

  /**
   * Settles a conversation: its work is done. Only one that rests can be settled: none that works, asks, or
   * still has a message waiting. Its program ends; it is resumed when the conversation is brought back and
   * asked again.
   */
  settle(threadId: string): void {
    const live = this.need(threadId);
    const thread = live.thread;
    // (One that asks is in the middle of a turn too: it is told what it waits for, not that it works.)
    if (thread.requests.length > 0) throw new Error('It asks you something: answer before settling it');
    if (running(thread) || thread.status === 'starting' || thread.status === 'working') throw new Error('It is still at work: stop it, or let it end, before settling it');
    if (thread.queue.length > 0) throw new Error('A message still waits to be sent in it');
    this.endProgram(live);
    this.apply(live, { type: 'settled', at: this.now() });
    this.arm(live);
    void live.saver.flush();
  }

  /** Brings a settled conversation back among the others. */
  unsettle(threadId: string): void {
    this.apply(this.need(threadId), { type: 'settled', at: null });
  }

  /** The program went by itself. A turn that ran fails on it; a conversation the provider no longer has begins anew. */
  private exited(live: Live, said: string | null): void {
    if (live.session?.kept) this.save(live);
    live.session = null;
    live.generation += 1;
    this.released(live);
    // Its helpers in the background ended with it: no orbit stays for work nobody does.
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
      // What it was to go on with is gone at the provider: said once, and the message is sent again to a new conversation.
      const first = live.thread.entries.find((entry) => entry.turn === turn.id && entry.kind === 'user');
      this.apply(live, { type: 'session-lost' });
      this.apply(live, { type: 'notice', id: randomUUID(), level: 'warn', text: 'The agent no longer has this conversation. It goes on from here without what was said before.' });
      if (first?.kind === 'user') {
        // As it was given the first time: Mozel's words before it (a note on a cut-off turn, what was said before) too.
        void this.deliver(live, first.id, live.sent?.userId === first.id ? live.sent.text : first.text, first.images);
        return;
      }
    }
    // Cut: what a call of it was doing when the program went is not known (the next message says so to the agent).
    this.fromDriver(live, { type: 'turn-ended', status: 'failed', error: last || 'The agent’s program ended before it answered', usage: null, cost: null, at: this.now(), cut: true });
  }

  /** A program that rests is ended after a while: it holds memory, and it is resumed when the next message comes. */
  private restIdle(live: Live): void {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = setTimeout(() => {
      live.idleTimer = null;
      if (live.session && !running(live.thread) && live.thread.status !== 'starting' && this.deps.holds?.(live.thread.id) !== true && helpersBehind(live.thread) === 0) this.endProgram(live);
      else if (live.session) this.restIdle(live);
    }, this.deps.idleMs ?? DEFAULT_IDLE_MS);
    live.idleTimer.unref();
  }

  // ----- a message --------------------------------------------------------------------------

  /**
   * A message of the user's. At rest it begins a turn. While a turn runs it waits its own turn
   * (the queue), or with `steer` goes into the running one, where the provider can take it.
   */
  async send(threadId: string, message: { text: string; images?: IncomingImage[]; steer?: boolean; after?: number; origin?: 'review' | 'resume' | 'beat' | 'parent' | 'teammate'; from?: string }): Promise<void> {
    const live = this.need(threadId);
    const text = message.text.replace(/\r\n?/g, '\n');
    const images = await this.keepImages(live, message.images ?? []);
    if (text.trim() === '' && images.length === 0) return;
    const thread = live.thread;
    // Something is asked while no turn runs (a plan put before the user at the end of its turn): a message is then
    // the user's way on, not something to wait behind a turn that is not there.
    const waits = thread.status === 'waiting' && running(thread) !== undefined;
    // Held for a time (a usage limit that resets then): it waits above the field and goes by itself when the time has come.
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
      // Another agent's words wait as the user's do, and keep who said them.
      const said = (message.origin === 'parent' || message.origin === 'teammate') && message.from ? { origin: message.origin, from: message.from } : {};
      this.apply(live, { type: 'queue', queue: [...thread.queue, { id: randomUUID(), text, images, ...said }] });
      return;
    }
    // At its limit of tokens: the words stay in the field, and the user is told why.
    if (overLimit(thread)) throw new Error(`It has used ${tokenWords(tokensUsed(thread))} of its limit of ${tokenWords(thread.tokenLimit ?? 0)} tokens: raise the limit in its menu, or take it off`);
    await this.begin(live, text, images, message.origin, message.from);
  }

  /**
   * A session the agent's own program kept (Claude Code's or Codex's history) brought into a new conversation: what was
   * said in it, turn by turn as it was, and its session, which the next message goes on in (resumed, not handed over).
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
   * The folders it may work in besides its own. Its program is told when it starts: one that runs
   * at rest ends here, and the next message starts it again with them, going on with the same session.
   */
  setDirs(threadId: string, dirs: readonly string[]): void {
    const live = this.need(threadId);
    if (running(live.thread) || live.thread.status === 'starting') throw new Error('Its turn is at work: give it another folder when the turn has ended.');
    this.apply(live, { type: 'settings', dirs: [...new Set(dirs)].slice(0, DIRS_MAX) });
    if (live.session) this.endProgram(live);
    void live.saver.flush();
  }

  /** In its agent's own sandbox, or not: from the next start of its program, the session going on (as a folder given). */
  setSandboxed(threadId: string, on: boolean): void {
    const live = this.need(threadId);
    if (running(live.thread) || live.thread.status === 'starting') throw new Error('Its turn is at work: change it when the turn has ended.');
    if ((live.thread.sandboxed === true) === on) return;
    this.apply(live, { type: 'settings', sandboxed: on });
    if (live.session) this.endProgram(live);
    void live.saver.flush();
  }

  /** Its limit of tokens (null: none); one under what it used already begins no new turn. */
  setTokenLimit(threadId: string, tokens: number | null): void {
    const live = this.need(threadId);
    this.apply(live, { type: 'settings', tokenLimit: tokens });
    if (overLimit(live.thread)) this.sayLimit(live);
    void live.saver.flush();
  }

  /** Says, once, that the conversation has used up its limit (a notice in it). */
  private sayLimit(live: Live): void {
    const thread = live.thread;
    const words = `It has used ${tokenWords(tokensUsed(thread))} of its limit of ${tokenWords(thread.tokenLimit ?? 0)} tokens: it begins no new turn until the limit is raised or taken off (its menu).`;
    const last = thread.entries.at(-1);
    if (last?.kind === 'notice' && last.text === words) return;
    this.apply(live, { type: 'notice', id: randomUUID(), level: 'warn', text: words });
  }

  private async begin(live: Live, text: string, images: string[], origin?: 'goal' | 'report' | 'review' | 'resume' | 'beat' | 'compact' | 'parent' | 'teammate', from?: string): Promise<void> {
    const threadId = live.thread.id;
    // Past its limit of tokens no turn begins: the user's own words wait above the field (Mozel's own go nowhere).
    if (overLimit(live.thread)) {
      if (!origin) this.apply(live, { type: 'queue', queue: [{ id: randomUUID(), text, images }, ...live.thread.queue] });
      this.sayLimit(live);
      return;
    }
    live.cancelled = false;
    this.apply(live, { type: 'status', status: 'starting' });
    const turnId = randomUUID();
    // The turn before was cut off (Mozel closed or crashed, or its program ended in it): what its run left is seen to
    // first, and the agent is told with this message what it was doing then.
    const cut = cutTurn(live.thread);
    const moved = await this.leftovers(live, cut !== null);
    if (this.threads.get(threadId) !== live) return;
    // How the folder stands before the turn: what the turn changed is read against it, and it is what a turn is taken back to.
    const before = await this.capture(live, `${turnId}-b`);
    if (this.threads.get(threadId) !== live) return;
    if (live.cancelled) {
      this.apply(live, { type: 'status', status: 'idle' });
      return;
    }
    // What goes with the user's own words besides (a page's conversation: the page), asked now that the turn begins.
    const extra = origin === undefined && this.deps.turnContext ? await this.deps.turnContext(live.thread).catch(() => null) : null;
    if (this.threads.get(threadId) !== live) return;
    if (live.cancelled) {
      this.apply(live, { type: 'status', status: 'idle' });
      return;
    }
    // An agent that does not know what was said here (handed over, branched or taken back into a new session) is
    // given it with this message: the words before, then the message itself, apart. The page shows the message only.
    const handed = live.thread.handoff !== null ? handoffContext(live.thread, live.thread.handoff) : '';
    this.apply(live, { type: 'turn-started', turn: turnId, at: this.now(), before: before?.commit ?? null });
    if (extra && extra.notice !== '') this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: extra.notice });
    const userId = randomUUID();
    this.apply(live, { type: 'user', id: userId, text, images, at: this.now(), ...(origin ? { origin } : {}), ...(from ? { from } : {}) });
    if (moved) this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: movedLockWords(moved) });
    if (live.thread.handoff !== null) this.apply(live, { type: 'handoff', from: null });
    // The start of a turn is written at once: a crash a moment later finds what was asked, and that it was under way.
    void live.saver.flush();
    // Mozel's note on the turn that was cut off goes before the rest; a command (`/compact`, `/review`) stays the whole message.
    const note = cut && !text.trimStart().startsWith('/') ? cutNote(live.thread, cut) : '';
    await this.deliver(live, userId, [note, handed, extra?.context ?? '', text].filter((part, at) => part !== '' || at === 3).join('\n\n'), images, origin === 'compact');
  }

  /**
   * Hands the conversation to another agent (a preset Mozel draws the conversation of): the program that ran ends,
   * and the next message starts the other agent in a session of its own, with what was said here going with it. The
   * leave and the plan carry over where the other agent has them; its model, effort and mode are its own defaults.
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
   * The conversation's folder moved (a quick chat made a project): its program ends, and the next
   * message begins a fresh session in the new folder, handed what was said (a program keeps its session under the
   * folder it ran in, so the old one is not to be found from there).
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

  /** Keeps a conversation as a resident, with its standing words (an empty string: none yet), or lets it be ordinary again. */
  setResident(threadId: string, soul: string | null): void {
    const live = this.need(threadId);
    this.apply(live, { type: 'resident', soul });
    void live.saver.flush();
    this.summaries();
  }

  /**
   * Makes what the agent holds of the conversation shorter (Claude Code's /compact, Codex's compaction, an ACP agent's
   * own compact command): a turn of its own, which ends with the agent's notice. An agent without one is given a fresh
   * session that is handed the newest of what was said, as a resident is when its context fills. Says which it was.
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

  /** How a conversation's context is made shorter (shared/agent.ts `compactWay`). */
  private compactWay(thread: AgentThread): 'message' | 'driver' | 'fresh' {
    return compactWay(thread.driver, this.offered(thread.presetId).commands);
  }

  /** A resident's context filled: its program ends, and the next message begins a fresh session with what was said. */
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

  /**
   * Gives a conversation a goal (`/goal`), and begins its first turn now, or after the turn that runs. A goal it had
   * before is put aside for this one.
   */
  setGoal(threadId: string, text: string): void {
    const live = this.need(threadId);
    const words = text.replace(/\r\n?/g, '\n').trim();
    if (words === '') throw new Error('A goal needs words: what “done” means');
    if (words.length > GOAL_TEXT_MAX) throw new Error(`A goal is ${GOAL_TEXT_MAX} characters at most`);
    this.apply(live, { type: 'goal', goal: { text: words, state: 'working', turns: 0, why: '', since: this.now() } });
    void this.goOn(live);
  }

  /** Pauses a goal, resumes one that was paused (its next turn begins when the conversation rests), or clears it. */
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
    // Resumed: it gets its turns anew.
    this.apply(live, { type: 'goal', goal: { ...goal, state: 'working', turns: 0, why: '' } });
    void this.goOn(live);
  }

  /** The goal's next turn, when the conversation rests and nothing of the user's waits before it. */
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

  /** Hands a message of the running turn to the program, starting it when it is not there. */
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
    // Its own way to make the context shorter, where the driver has one that is not a message (Codex's).
    if (compact && session.compact) session.compact(userId);
    else session.send(userId, text, await this.loadImages(live, images), false);
    this.restIdle(live);
  }

  /**
   * A checkpoint of the folder as it stands, under the conversation's name. The turn waits for it
   * only so long; the writing itself is kept track of until it has ended, because a conversation
   * that is let go meanwhile must take the checkpoint with it (`remove`).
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
    // The checkpoint took its time, and the conversation has gone on meanwhile: the turn that began since has
    // its own say about what is news and about what waits (stopped, it keeps it), not this one.
    if (live.thread.turns.at(-1)?.id !== turnId) return;
    // Its limit of tokens reached in this turn: said now, before anything that waits would begin.
    if (overLimit(live.thread)) this.sayLimit(live);
    // A resident whose context filled: its next message begins a fresh session, with the newest of what was said.
    if (status === 'completed' && shouldRotate(live.thread)) this.rotate(live);
    // A turn the user stopped themselves is no news to them.
    if (status !== 'interrupted' && !this.asleep(live) && !quiet) this.deps.attention?.(live.thread, status === 'failed' ? 'failed' : 'done');
    // What waited its turn goes next; after a turn that was stopped or failed it stays, for the user to send or drop.
    // (A message held for a time is not one of them until its time has come.)
    const now = this.now();
    const next = live.thread.queue.find((queued) => queued.after === undefined || queued.after <= now);
    // A goal at work: a turn that was stopped or failed pauses it; one whose answer says the goal is met ends it.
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
    // Nothing of the user's waits: what the tasks it started did is said, then the goal goes on.
    if (status === 'completed' && (await this.sayReports(live))) return;
    if (status === 'completed') await this.goOn(live);
  }

  /**
   * What a task this conversation's agent started did (`taskReport`): said to it at once when it rests, or after the
   * turn that runs; several that waited go as one message. After a stop they wait for a turn that ends as it should.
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

  /** What the agent said last in a turn, at the top level (not what a sub-agent said). */
  private lastAnswer(live: Live, turnId: string): string {
    const said = live.thread.entries.filter((entry) => entry.kind === 'text' && entry.turn === turnId && entry.parent === null);
    const last = said.at(-1);
    return last?.kind === 'text' ? last.text : '';
  }

  /** Stops the running turn. What the agent did until now stays. */
  interrupt(threadId: string): void {
    const live = this.need(threadId);
    const turn = running(live.thread);
    if (!turn) {
      // Not at the program yet (its checkpoint, its start): the turn is dropped when it gets there.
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
      // Ended by Mozel in the middle of whatever it did: cut, as when it goes by itself.
      this.fromDriver(live, { type: 'turn-ended', status: 'interrupted', error: null, usage: null, cost: null, at: this.now(), cut: true });
    }, STOP_AFTER_MS);
  }

  /** The user's answer to a request: a permission, a question, a plan. */
  answer(threadId: string, answer: AgentAnswer): void {
    const live = this.need(threadId);
    if (!live.thread.requests.some((request) => request.id === answer.requestId)) return;
    // A request of Mozel's own: answered here, the agent's program knows nothing of it.
    if (this.own.has(answer.requestId)) return this.settleOwn(answer.requestId, answer.choice === 'allow' || answer.choice === 'allow-session');
    const request = live.thread.requests.find((r) => r.id === answer.requestId);
    // A plan that was put before the user after its turn had ended (a provider whose plan is a turn of its own):
    // no turn waits on the answer, and the program may have been ended meanwhile. What follows from the answer is
    // the conversation's next message: the building, under the leave that was given, or the user's words to plan on.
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
    // Beyond once only where the card offered it: a stop the slider did not have, a hollow one, or a locked slider is refused.
    const stop = answer.reach ?? (answer.choice === 'allow-session' ? 'conversation' : 'once');
    if (request?.kind === 'permission' && answer.choice !== 'deny' && stop !== 'once' && (answer.reach !== undefined || request.reach) && !stopAllowed(request.reach, stop)) throw new Error('That reach is not offered for this request');
    live.session.answer(answer);
    // Allowed beyond once: written down, and the receipt goes under the call.
    if (request?.kind === 'permission' && (answer.choice === 'allow' || answer.choice === 'allow-session') && stop !== 'once' && this.deps.approvals && request.reach) {
      const session = live.session;
      const approvals = this.deps.approvals;
      // (A program in the keeper says what it was told to remember with the answer's reply.)
      void (session.sentPermissions ? session.sentPermissions() : Promise.resolve(session.lastSentPermissions?.() ?? []))
        .then((sent) => approvals.gave(live.thread, request, stop, live.env, sent))
        .then((leave) => {
          if (request.entry && this.threads.get(threadId) === live) this.apply(live, { type: 'leave', id: request.entry, leave });
        })
        .catch((error: unknown) => console.warn('[agent] a leave could not be written down:', error));
    }
    // Words with a refusal, for a provider whose refusal carries none: sent as a message of the user's
    // (into the running turn where that can be done, after it otherwise).
    if (request?.kind !== 'question' && answer.choice === 'deny' && answer.text?.trim() && !this.capabilities(live.thread).refusalWords) {
      void this.send(threadId, { text: answer.text, steer: true }).catch(() => undefined);
    }
    // A plan that is approved names what the agent may do from there on: that is the thread's now.
    if (request?.kind === 'plan' && answer.choice === 'allow') {
      this.apply(live, { type: 'settings', plan: false, ...(answer.access ? { access: answer.access } : {}) });
      // Planned with a model of its own: it builds with the conversation's.
      if (live.thread.planModel && live.thread.planModel !== live.thread.model && !live.session.setModel(live.thread.model, live.thread.effort)) live.restart = true;
    }
    this.restIdle(live);
  }

  /**
   * A plan the user edited as a document and approved: built as edited. A plan whose turn has ended begins its building
   * with the edited words; one that a running turn waits on is approved, and the edited words go into that turn at
   * once (after it, for an agent that takes nothing while it works).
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

  /** The model it plans with, while plan mode is on (null: the same as it builds with). */
  setPlanModel(threadId: string, model: string | null): void {
    const live = this.need(threadId);
    this.apply(live, { type: 'settings', planModel: model });
    if (live.session && live.thread.plan && !live.session.setModel(this.modelNow(live.thread), live.thread.effort)) live.restart = true;
  }

  /** The model a conversation works with now: its planning model while plan mode is on, where it has one. */
  private modelNow(thread: AgentThread): string | null {
    return thread.plan && thread.planModel ? thread.planModel : thread.model;
  }

  // ----- the queue ----------------------------------------------------------------------------

  /** Changes a queued message's words, or with null takes it out. */
  editQueued(threadId: string, id: string, text: string | null): void {
    const live = this.need(threadId);
    // Another agent's words (its lead's, a teammate's) are taken out or left, never rewritten: they go as that agent's.
    if (text !== null && live.thread.queue.some((q) => q.id === id && q.origin !== undefined)) throw new Error('Another agent’s words are not changed: take them out, or let them go.');
    const queue = text === null ? live.thread.queue.filter((q) => q.id !== id) : live.thread.queue.map((q): QueuedMessage => (q.id === id ? { ...q, text } : q));
    this.apply(live, { type: 'queue', queue });
  }

  /** Sends a queued message now: into the running turn where the provider can take it, as a turn of its own at rest. */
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

  // ----- what was chosen ----------------------------------------------------------------------

  /** Another model, effort, leave or plan mode. Takes hold at once where the program can; otherwise with the next message. */
  configure(threadId: string, patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; mode?: string }): void {
    const live = this.need(threadId);
    const capabilities = this.capabilities(live.thread);
    // One of the agent's own modes: told to the program that runs (which says when it is in it); kept for the next one otherwise.
    if (patch.mode !== undefined && this.offered(live.thread.presetId).modes.some((mode) => mode.id === patch.mode)) {
      if (live.session?.setMode) live.session.setMode(patch.mode);
      else this.apply(live, { type: 'mode', mode: patch.mode });
    }
    // A model the agent's own list does not hold is one the user names: kept with the preset, and offered from then on.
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

  /** The words in the composer that are not sent yet. Kept, not told to anyone. */
  draft(threadId: string, text: string): void {
    const live = this.threads.get(threadId);
    if (!live || live.thread.draft === text) return;
    live.thread = { ...live.thread, draft: text.slice(0, 400_000) };
    this.save(live);
  }

  /** Words put aside from the composer ('' when they were taken back). Kept, not told to anyone. */
  stash(threadId: string, text: string): void {
    const live = this.threads.get(threadId);
    if (!live || live.thread.stash === text) return;
    live.thread = { ...live.thread, stash: text.slice(0, 400_000) };
    this.save(live);
  }

  /** Marked unread by the user (Conductor's): its row calls again until it is opened. */
  unsee(threadId: string): void {
    const live = this.threads.get(threadId);
    if (live) this.apply(live, { type: 'unseen' });
  }

  /** The user has the conversation before them. */
  seen(threadId: string): void {
    const live = this.threads.get(threadId);
    if (live) this.apply(live, { type: 'seen' });
  }

  // ----- a turn read, and taken back ----------------------------------------------------------

  /** The files a turn changed. */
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
   * Takes the conversation back to before a turn: that turn and every later one are gone from
   * it, and the agent is told so when it is next started. With `files` the folder goes back to
   * how it stood before that turn as well. The turn's first message comes back to be written
   * again.
   */
  async rewind(threadId: string, turnId: string, files: boolean): Promise<RewindResult> {
    const live = this.need(threadId);
    const index = live.thread.turns.findIndex((t) => t.id === turnId);
    const turn = live.thread.turns[index];
    if (!turn) return { ok: false, message: 'That turn is not there any more', text: '' };
    // Files are not put back under an agent that is writing them: another conversation at work in the same folder is stopped first.
    const beside = files ? this.sharing(threadId).find((other) => other.status === 'starting' || other.status === 'working' || other.status === 'waiting') : undefined;
    if (beside) return { ok: false, message: `“${beside.title}” is at work in the same folder: stop it before the files go back`, text: '' };
    // Whatever runs is over: the program is ended, and a turn that ran is said to have been stopped.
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
    // What goes is put aside whole, for a week: going back can itself be taken back (the score brings it back).
    this.putAside(live.thread, turnId, files);
    if (this.capabilities(live.thread).rewind) {
      // The provider's handle on the last turn that still counts, and on the first that does not.
      const keep = live.thread.turns.slice(0, index).reverse().find((t) => t.anchor !== null)?.anchor ?? null;
      this.apply(live, { type: 'rewound', turn: turnId, rewind: { keep, drop: turn.anchor } });
      // Nothing of the session is left to go on from (the first turn, or one from before a new session
      // began): the agent begins anew, and where the page still shows more than it will know, that is said.
      if (keep === null) {
        this.apply(live, { type: 'session-lost' });
        // What is left of the conversation goes with the next message, as after a hand-over.
        if (index > 0) {
          this.apply(live, { type: 'handoff', from: live.thread.handoff ?? (this.deps.presets().find((p) => p.id === live.thread.presetId)?.name ?? live.thread.presetId) });
          this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: 'A new session from here: what was said before goes with the next message.' });
        }
      }
    } else {
      // An agent that cannot be taken back in its own memory (an ACP agent without forks): the conversation is, and the
      // agent begins a new session from here, with what is left of it going with the next message (decision 0009).
      this.apply(live, { type: 'rewound', turn: turnId, rewind: { keep: null, drop: null } });
      this.apply(live, { type: 'session-lost' });
      if (index > 0) {
        this.apply(live, { type: 'handoff', from: live.thread.handoff ?? (this.deps.presets().find((p) => p.id === live.thread.presetId)?.name ?? live.thread.presetId) });
        this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: 'This agent cannot be taken back itself: a new session from here, and what was said before goes with the next message.' });
      }
    }
    return { ok: true, message, text: first?.kind === 'user' ? first.text : '' };
  }

  /** Where the words of a search stand in what was said, over every conversation: the one last in use first. */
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

  /** The other conversations that work where this one does: in the same folder, in one inside it, or in one around it. */
  sharing(threadId: string): AgentThread[] {
    const own = this.threads.get(threadId)?.thread;
    if (!own) return [];
    return [...this.threads.values()].map((live) => live.thread).filter((other) => other.id !== threadId && sharesFolder(other.cwd, own.cwd));
  }

  // ----- put aside ---------------------------------------------------------------------------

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
      // It is the agent's no more: brought back, it begins a session of its own, and what it shows goes with its first message.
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
    // The newest few are kept of one conversation: each is a copy of all of it.
    for (const old of this.asidesOf(source.id).slice(ASIDES_A_THREAD)) this.dropAside(old.id);
    // The pictures its messages show are kept with it.
    void cp(path.join(this.deps.dir, 'files', source.id), path.join(this.deps.dir, 'files', thread.id), { recursive: true }).catch(() => undefined);
  }

  /** What a conversation was before each time it went back, the last time first: only what is still kept. */
  asidesOf(threadId: string): Aside[] {
    this.expireAsides();
    return [...this.asides.values()].filter((aside) => aside.of === threadId).sort((a, b) => b.at - a.at);
  }

  /** Whose it was, for the one who brings it back. */
  aside(asideId: string): Aside | undefined {
    return this.asides.get(asideId);
  }

  /**
   * Brings back what was put aside, as a conversation of its own (the one that went back stays as it is): named after
   * what it is, first, and in a new session, so that what it shows goes with its first message.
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

  /** Lets what was put aside go: its file and its pictures. */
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
   * A branch: a new conversation that knows what was said before a turn, in the same folder
   * with the same agent; the one it is taken from stays as it is. The agent is told when the
   * branch is first written to.
   */
  fork(threadId: string, turnId: string | null, title = ''): AgentThread {
    const live = this.need(threadId);
    const source = live.thread;
    // Off a turn: what was said before it. Off no turn: everything said so far (a conversation on the side).
    const index = turnId === null ? source.turns.length : source.turns.findIndex((t) => t.id === turnId);
    if (index === -1) throw new Error('That turn is not there any more');
    const kept = source.turns.slice(0, index).filter((turn) => turn.status !== 'running');
    const ids = new Set(kept.map((turn) => turn.id));
    const keep = [...kept].reverse().find((turn) => turn.anchor !== null)?.anchor ?? null;
    // With a session of the provider's and a turn in it to branch after, the branch knows what the turns it shows said (an
    // agent that forks only from a session's end, where the branch keeps every turn).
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
      // A branch is a conversation of its own: what was guessed for the other one, and its sleep, are not its.
      suggestion: null,
      snooze: null,
      settled: null,
      sessionRef: from ? source.sessionRef : null,
      rewind: from ? { keep, drop: source.turns[index]?.anchor ?? null, fork: true } : null,
      // Without the provider's own branch, what the branch shows goes with its first message (the source's own name for whom it came from).
      handoff: from || kept.length === 0 ? null : (source.handoff ?? (this.deps.presets().find((p) => p.id === source.presetId)?.name ?? source.presetId)),
      createdAt: now,
      updatedAt: now,
    };
    const branch = this.live(thread);
    this.threads.set(thread.id, branch);
    // Without one it begins anew, and what it shows goes with its first message: said where the branch begins.
    if (!from && kept.length > 0) this.apply(branch, { type: 'notice', id: randomUUID(), level: 'info', text: 'A branch in a new session: what was said before goes with its first message.' });
    // The pictures its messages show are kept with it.
    void cp(path.join(this.deps.dir, 'files', source.id), path.join(this.deps.dir, 'files', thread.id), { recursive: true }).catch(() => undefined);
    this.save(branch);
    this.summaries();
    return branch.thread;
  }

  /**
   * The agent's program starts again with its next message, in the same session where it can resume one: what it reads
   * when it starts (its instruction files, its skills' list) is read anew. The conversation stays as it is.
   */
  restart(threadId: string): void {
    const live = this.need(threadId);
    if (running(live.thread) || live.thread.status === 'starting') throw new Error('The agent is at work: stop it first, then restart it');
    // With no program, the next message starts one (`session`), resuming the session it had.
    this.endProgram(live);
  }

  /** A new session in the same conversation: the agent starts from here without what was said before; the page keeps it all. */
  fresh(threadId: string): void {
    const live = this.need(threadId);
    if (running(live.thread) || live.thread.status === 'starting') throw new Error('The agent is at work: stop it first, then begin a new session');
    this.endProgram(live);
    this.apply(live, { type: 'session-lost' });
    if (live.thread.turns.length > 0) this.apply(live, { type: 'notice', id: randomUUID(), level: 'info', text: 'A new session: the agent goes on from here without what was said before.' });
  }

  // ----- pictures ---------------------------------------------------------------------------

  /** The conversation's own folder of files (its pictures, what the user attached to answers): its agent may read it. */
  filesDir(threadId: string): string {
    return path.join(this.deps.dir, 'files', threadId);
  }

  /**
   * What the user attached to an answer: pictures of the field (as they came) and files already copied in by main, kept
   * in the conversation's own folder under answers/; their paths, for the answer's words.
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
    // Copies main made of files the user picked: taken only from this conversation's folder for answers.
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

  /** A picture that was sent in a thread, for the page to show. */
  async image(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null> {
    if (!this.threads.has(threadId) || !IMAGE_NAME.test(name)) return null;
    const extension = name.split('.').pop() ?? '';
    const mediaType = Object.entries(IMAGE_TYPES).find(([, ext]) => ext === extension)?.[0];
    const bytes = await readFile(path.join(this.deps.dir, 'files', threadId, name)).catch(() => null);
    return mediaType && bytes ? { mediaType, data: bytes.toString('base64') } : null;
  }

  // ----- what a provider offers ---------------------------------------------------------------

  /**
   * What an agent offers is told in pieces by some (a handshake says its version, a session its
   * commands and modes): a piece that names nothing of a kind leaves what was known of that kind.
   */
  private keepCatalog(presetId: string, catalog: AgentCatalog): void {
    const known = this.catalogs.get(presetId) ?? EMPTY_CATALOG;
    this.catalogs.set(presetId, {
      models: catalog.models.length > 0 ? catalog.models : known.models,
      commands: catalog.commands.length > 0 ? catalog.commands : known.commands,
      modes: catalog.modes.length > 0 ? catalog.modes : known.modes,
      version: catalog.version ?? known.version,
      // Said with every handshake: the last one stands (an agent updated to one that cannot fork any more).
      forks: catalog.forks !== undefined ? catalog.forks : (known.forks ?? null),
    });
    this.saveCatalogs();
  }

  private saveCatalogs(): void {
    this.catalogSaver.schedule(() => writeJsonFileAtomic(path.join(this.deps.dir, 'catalog.json'), { version: VERSION, presets: Object.fromEntries(this.catalogs), named: Object.fromEntries(this.named) }));
  }

  /** The models each agent is known to offer (from its conversations so far, and those the user named for it). */
  knownModels(): Array<{ presetId: string; models: AgentModel[] }> {
    const ids = new Set([...this.catalogs.keys(), ...this.named.keys()]);
    return [...ids].map((presetId) => ({ presetId, models: this.offered(presetId).models })).filter((known) => known.models.length > 0);
  }

  /** The models a preset's agent lists, as far as they are known (with the ones the user named). */
  modelsOf(presetId: string): AgentModel[] {
    return this.offered(presetId).models;
  }

  /** What a preset's agent offers, with the models the user named after its own. */
  private offered(presetId: string, catalog: AgentCatalog = this.catalogs.get(presetId) ?? EMPTY_CATALOG): AgentCatalog {
    const own = new Set(catalog.models.map((model) => model.id));
    const named = (this.named.get(presetId) ?? []).filter((model) => !own.has(model));
    return named.length === 0 ? catalog : { ...catalog, models: [...catalog.models, ...named.map((model) => ({ id: model, name: model, says: 'A model you named', efforts: [] }))] };
  }

  private nameModel(presetId: string, model: string): void {
    if (!MODEL_NAME.test(model)) throw new Error('That is not a name a model can have');
    const named = this.named.get(presetId) ?? [];
    if (named.includes(model)) return;
    // The newest first; the oldest goes when there are too many.
    this.named.set(presetId, [model, ...named].slice(0, NAMED_MAX));
    this.saveCatalogs();
  }

  /** A model the user named is taken out of a preset's list again. */
  forgetModel(presetId: string, model: string): void {
    const named = this.named.get(presetId) ?? [];
    if (!named.includes(model)) return;
    this.named.set(presetId, named.filter((entry) => entry !== model));
    this.saveCatalogs();
  }

  /** The models and commands a preset's program offers: what was last heard at once, asked anew once per run. */
  async catalog(presetId: string): Promise<AgentCatalog> {
    const known = this.catalogs.has(presetId) ? this.offered(presetId) : undefined;
    // No program is asked for its list while programs may not be started: what was last heard stands.
    if (this.deps.refuse?.()) return known ?? this.offered(presetId);
    const asked = this.asking.get(presetId);
    if (asked) return known ?? asked;
    const ask = (async (): Promise<AgentCatalog> => {
      const preset = this.deps.presets().find((p) => p.id === presetId);
      const kind = preset ? driverOf(preset) : null;
      const driver = kind ? this.deps.drivers[kind] : undefined;
      const program = preset && driver ? await this.deps.find(preset.command) : null;
      if (!preset || !driver || !program) return known ?? this.offered(presetId);
      // Asked from the profile's own folder: no project's settings or instructions are read for it.
      await mkdir(this.deps.dir, { recursive: true });
      const catalog = await driver.catalog({ program, args: preset.args, cwd: this.deps.dir, env: await this.deps.environment() });
      if (catalog.models.length > 0 || catalog.commands.length > 0 || catalog.version) this.keepCatalog(presetId, catalog);
      return this.offered(presetId, this.catalogs.get(presetId) ?? catalog);
    })();
    this.asking.set(presetId, ask);
    return known ?? ask;
  }

  /** Whether a preset's program is there to be started. */
  async installed(presetId: string): Promise<boolean> {
    const preset = this.deps.presets().find((p) => p.id === presetId);
    return preset ? (await this.deps.find(preset.command)) !== null : false;
  }

  // ----- away ---------------------------------------------------------------------------------

  /** Lets a conversation go for good: its program ends, its file, its pictures and its checkpoints are removed. */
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
    // A checkpoint that is still being written (the turn ended a moment ago) would be written after the others
    // were dropped, and stay for ever: it is waited for, as long as a turn would wait for it.
    if (live.captures.size > 0) await withTimeout(Promise.allSettled([...live.captures]), CHECKPOINT_WAIT_MS);
    await dropCheckpoints(live.thread.cwd, threadId).catch(() => undefined);
    // What was put aside of it goes with it.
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
