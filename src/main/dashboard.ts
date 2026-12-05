// The dashboard: the one board, kept by main and shown by any window, and the one timer that reads
// its widgets. Only while Mozel is open and the Mac is awake: nothing is left behind to run while Mozel is closed, and a
// suspend stops the timer until the resume. A widget read only in sight (`refresh.while`, Mozel's own values) is read
// while a window shows the dashboard; one read while Mozel is open (a program, a feed) is read in the background, at its
// interval, once its host or program is allowed (asked once per host or program, on the widget's face). Every read of a
// program and every fetch is written to the Activity. What fell due while Mozel was closed or the Mac slept is read once,
// spread over the first minute.
//
// The board is `dashboard.json` in the profile (the specs and the approvals); the last data of each widget, the Activity
// and what a read keeps between reads (a feed's ETag) are `dashboard-cache.json`, so that a restart shows the last values,
// marked as old, until they are read again.

import { readFile, rename, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import type { AgendaAction } from '../shared/agenda.ts';
import { AccessRefused, type AccessStatus, type Service } from '../shared/eventkit.ts';
import { shapeOf, type Read } from '../shared/widget-pipe.ts';
import { QUOTES_FLOOR, seriesCovers, type QuotePeriod } from '../shared/quotes.ts';
import { BOARD_PRESETS, CATALOG, LAST_BOARD, SAVED_MAX, boardOfPreset, checkGallery, cleanName, emptyGallery, freshId, galleryView, specOfEntry, stocksSpec, type Gallery, type SavedBoard, type SavedWidget } from '../shared/dash-gallery.ts';
import { linksSpec, madeWidget, makePrompt, MAKE_SHAPE, noteSpec, sampleOf, userWidgetId, type Template } from '../shared/widget-make.ts';
import { below, cellsOverlap, place, readingOrder, ROWS_MAX, spanIn, spotsOf, type Cell, type Cells, type Spot } from '../shared/dash-grid.ts';
import {
  approvalAsks,
  BUILT_IN,
  cellsOfBoard,
  checkBoard,
  checkWidget,
  defaultBoard,
  EVERY_MS,
  floorOfSource,
  inSightOnly,
  intervalOf,
  KINDS,
  LAUNCHER_ID,
  nextDaily,
  permissionsOf,
  sizesOf,
  withinHours,
  type LauncherSize,
  type Size,
  type ActivityEntry,
  type Board,
  type DashboardView,
  type Item,
  type Projects,
  type Refresh,
  type RefreshOn,
  type Source,
  type WidgetData,
  type WidgetSpec,
  type WidgetProposal,
  type WidgetState,
} from '../shared/widgets.ts';

export interface ReadContext {
  /** The projects the widget is about: their names and folders. */
  projects: Array<{ name: string; folder: string }>;
  /** What this read kept from its last time (a feed's ETag and body, nettop's last sample). Kept over a restart. */
  memo: Record<string, unknown>;
}

/** What one source gave: its records (or, for a test, the widget's data itself), and what it did that the Activity names. */
export interface ReadOutcome {
  read?: Read;
  data?: WidgetData;
  activity?: Array<Omit<ActivityEntry, 'at' | 'widgetId' | 'title'>>;
}

/** Reads one source for one widget; throws with one line for the user. */
export type Reader = (source: Source, spec: WidgetSpec, context: ReadContext) => Promise<ReadOutcome>;

/** A cell of the board as a window draws it: its column and row on a grid of `columns` columns. */
export interface At {
  col: number;
  row: number;
  columns: number;
}

export interface DashboardDeps {
  /** The icon a site last showed, for the rows of a list of links. */
  siteIcon?: (url: string) => string | undefined;
  file: string;
  cacheFile: string;
  read: Reader;
  /** The projects a widget's `projects` names, now (by Mozel's ids for them). */
  projects: (projects: Projects) => Array<{ name: string; folder: string }>;
  /** Every project open in Mozel, with Mozel's id for it (the back's chips). */
  allProjects: () => Array<{ id: string; name: string }>;
  changed: (view: DashboardView) => void;
  /** Whether a window (by its key) is still open: one that closed while showing the dashboard does not keep it in sight. */
  alive?: (key: string) => boolean;
  /**
   * The to-do and calendar widgets' side (main/agenda.ts): a change the user pressed, macOS's question for a service,
   * an event opened in Calendar, System Settings' pane, and what their backs choose from. Absent: none of it.
   */
  agenda?: {
    act: (spec: WidgetSpec, action: AgendaAction) => Promise<{ what: string }>;
    request: (service: Service) => Promise<AccessStatus>;
    openEvent: (key: string) => Promise<void>;
    /** A reminder opened in Reminders (its row's menu). */
    openTodo?: (key: string) => Promise<void>;
    openPrivacy: (service: Service) => Promise<void>;
    choices: () => NonNullable<DashboardView['agenda']>;
  };
  /**
   * Asks the AI the user chose for dashboard widgets (Settings › Agents › Mozel's own AI) once, through its host, for a
   * widget in `shape` (main/mozel-ai.ts, `ask('dashboard', …)`); `by` says who answered ("Claude · Claude Haiku 5.5").
   * Absent: New Widget… says it cannot be made here.
   */
  make?: (ask: { title: string; prompt: string; shape: object; what: string }) => Promise<{ answer: unknown; by: string }>;
  /** Mozel's own tests may name test sources (never a packaged build). */
  allowTest?: boolean;
  /**
   * A build from source under test only (`MOZEL_DASH_PACE`): every interval is this many times shorter, so that a test
   * can see a refresh pace honoured in seconds. 1 (or absent) everywhere else.
   */
  pace?: number;
  now?: () => number;
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
  io?: { read: (file: string) => Promise<string | null>; write: (file: string, text: string) => Promise<void>; writeSync: (file: string, text: string) => void; moveAside: (file: string) => Promise<void> };
}

interface Runtime {
  data: WidgetData | null;
  at: number | null;
  error: string | null;
  why: 'closed' | 'slept' | null;
  reading: boolean;
  /** When the timer is to read it next (null: not by the timer). */
  next: number | null;
  notes: string[];
  /** macOS does not let it be read (yet): which service, and where it stands. */
  access: NonNullable<WidgetState['access']> | null;
  /** The last change pressed on it that failed, in one line. */
  wrote: NonNullable<WidgetState['wrote']> | null;
  /** A change landed while it was being read: read it again when that read ends. */
  again: boolean;
}

/** The keys an approval can have: a program, a host, an MCP server, a folder, a model's run and its files. */
const APPROVAL_KEY = /^(program:(gh|glab)|ai:dashboard|host:[a-z0-9.-]{1,253}|mcp:[A-Za-z0-9][A-Za-z0-9_.-]{0,63}|folder:.{1,1024}|files:[a-z0-9,-]{1,500}|run:w-[a-z0-9-]{1,40})$/;
const ACTIVITY_MAX = 500;
const ACTIVITY_DAYS = 7;
const CATCH_UP_MS = 60_000;
const PARALLEL = 2;
/** A read that takes longer than this is let go (it says so) and tried again at its next time. */
const READ_TIMEOUT_MS = 90_000;

const fsIo = {
  read: (file: string) => readFile(file, 'utf8').catch(() => null),
  write: async (file: string, text: string) => {
    await writeFile(`${file}.tmp`, text, { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  },
  writeSync: (file: string, text: string) => writeFileSync(file, text, { mode: 0o600 }),
  moveAside: (file: string) => rename(file, `${file}.unread-${Date.now()}`).catch(() => undefined),
};

/** The events a widget is read on: what its spec says, else what its sources' kinds begin with. */
function onOf(spec: WidgetSpec): RefreshOn[] {
  return spec.refresh.on ?? [...new Set(spec.sources.flatMap((source) => KINDS[source.kind].on))];
}

export class Dashboard {
  private readonly deps: DashboardDeps;
  private readonly now: () => number;
  private readonly io: NonNullable<DashboardDeps['io']>;
  private readonly timers: NonNullable<DashboardDeps['timers']>;
  private board: Board = defaultBoard();
  /** What the user allowed: each key once, with when, and for a model's run the hash of what it allowed. */
  private approvals: Record<string, { at: number; hash?: string }> = {};
  private readonly runtime = new Map<string, Runtime>();
  private memo: Record<string, Record<string, unknown>> = {};
  private activity: ActivityEntry[] = [];
  /** Reads under way, by what they read: two widgets that read the same thing are given one read. */
  private readonly inflight = new Map<string, Promise<ReadOutcome>>();
  private readonly visible = new Set<string>();
  private readonly queue: string[] = [];
  private timer: unknown = null;
  private saveTimer: unknown = null;
  private started = false;
  private stopped = false;
  private asleep = false;
  private running = 0;
  private bootedAt = 0;
  /** The services macOS is asking about now (its question is up). */
  private readonly asking = new Set<Service>();
  /** The widgets taken off the board since Mozel started, as they were: what Undo puts back (never kept on disk). */
  private readonly removed = new Map<string, { spec: WidgetSpec; index: number; spot: Spot | null; run: Runtime | null }>();
  /** A widget being made by the AI now: a second ask waits for it to end. */
  private making = false;
  /** The widget New Widget… last proposed, shown as a preview and not on the board until it is added. */
  private proposal: { spec: WidgetSpec; data: WidgetData | null; at: number | null; notes: string[] } | null = null;
  /** The gallery: Mozel's presets the user hid, and the user's own; kept with the board. */
  private gallery: Gallery = emptyGallery();
  /** The user's own presets deleted since Mozel started, as they were: what Undo puts back (never kept on disk). */
  private readonly deleted = new Map<string, { kind: 'board'; saved: SavedBoard } | { kind: 'widget'; saved: SavedWidget }>();
  /** When a ticker's switch last asked for a period's closes, by widget and period: once in the floor at most. */
  private readonly periodAsks = new Map<string, number>();
  /** The name of the preset whose apply made `d-last` (its words: "Before “Investor”"). */
  private lastName = 'a preset';

  constructor(deps: DashboardDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.io = deps.io ?? fsIo;
    this.timers = deps.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  }

  // ----- loading and saving ------------------------------------------------------------------------------------------

  async load(): Promise<void> {
    this.bootedAt = this.now();
    const text = await this.io.read(this.deps.file);
    if (text !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      const file = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
      const board = file ? checkBoard(file['board'], { allowTest: this.deps.allowTest ?? false }) : null;
      if (board?.ok) {
        this.board = board.value;
        this.gallery = checkGallery(file?.['gallery'], { allowTest: this.deps.allowTest ?? false });
        const approvals = file?.['approvals'];
        if (approvals && typeof approvals === 'object' && !Array.isArray(approvals))
          for (const [key, kept] of Object.entries(approvals)) {
            const entry = kept && typeof kept === 'object' ? (kept as Record<string, unknown>) : null;
            if (!APPROVAL_KEY.test(key) || typeof entry?.['at'] !== 'number') continue;
            this.approvals[key] = { at: entry['at'], ...(typeof entry['hash'] === 'string' ? { hash: entry['hash'] } : {}) };
          }
      } else {
        // A file this Mozel cannot read (a newer version's, or broken) is kept aside, never written over.
        console.warn('[dashboard] dashboard.json could not be read; it is kept aside:', board && !board.ok ? board.errors.slice(0, 3) : 'not JSON');
        await this.io.moveAside(this.deps.file);
      }
    }
    const cache = await this.io.read(this.deps.cacheFile);
    if (cache === null) return;
    try {
      const raw = JSON.parse(cache) as { widgets?: Record<string, { data?: WidgetData; at?: number; error?: string | null }>; memo?: Record<string, Record<string, unknown>>; activity?: ActivityEntry[] };
      for (const spec of this.board.widgets) {
        const kept = raw.widgets?.[spec.id];
        if (!kept || typeof kept.at !== 'number' || !kept.data || kept.data.shape !== spec.shape) continue;
        this.runtime.set(spec.id, { data: kept.data, at: kept.at, error: typeof kept.error === 'string' ? kept.error : null, why: null, reading: false, next: null, notes: [], access: null, wrote: null, again: false });
      }
      if (raw.memo && typeof raw.memo === 'object' && !Array.isArray(raw.memo)) this.memo = raw.memo;
      if (Array.isArray(raw.activity)) this.activity = raw.activity.filter((entry) => entry && typeof entry.at === 'number' && entry.at > this.now() - ACTIVITY_DAYS * 86_400_000).slice(-ACTIVITY_MAX);
    } catch {
      /* an unreadable cache is only old values: begin without them */
    }
  }

  private saveBoard(): void {
    void this.io.write(this.deps.file, JSON.stringify({ board: this.board, approvals: this.approvals, gallery: this.gallery }, null, 1)).catch((error: unknown) => console.warn('[dashboard] could not be saved:', error));
  }

  private cacheText(): string {
    const widgets: Record<string, { data: WidgetData | null; at: number | null; error: string | null }> = {};
    for (const [id, run] of this.runtime) if (run.data !== null) widgets[id] = { data: run.data, at: run.at, error: run.error };
    return JSON.stringify({ widgets, memo: this.memo, activity: this.activity });
  }

  private saveCache(): void {
    if (this.saveTimer !== null || this.stopped) return;
    this.saveTimer = this.timers.set(() => {
      this.saveTimer = null;
      void this.io.write(this.deps.cacheFile, this.cacheText()).catch(() => undefined);
    }, 1_500);
  }

  // ----- the timer ---------------------------------------------------------------------------------------------------

  /** Begins: what fell due while Mozel was closed is read once, spread over the first minute; the rest at its time. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    const overdue: string[] = [];
    for (const spec of this.board.widgets) {
      const run = this.run(spec.id);
      const due = this.dueAfter(spec, run.at);
      if (run.at !== null && due !== null && due <= this.bootedAt && !inSightOnly(spec)) {
        run.why = 'closed';
        overdue.push(spec.id);
      } else run.next = due;
    }
    this.spread(overdue);
    this.arm();
    this.changed();
  }

  /** Mozel quits: nothing new begins, and what is known is written at once. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const handle of [this.timer, this.saveTimer]) if (handle !== null) this.timers.clear(handle);
    this.timer = null;
    this.saveTimer = null;
    this.queue.length = 0;
    try {
      this.io.writeSync(this.deps.cacheFile, this.cacheText());
    } catch {
      /* the next start reads everything again */
    }
  }

  /** The Mac goes to sleep: the timer stops, and nothing new begins. */
  suspend(): void {
    this.asleep = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.queue.length = 0;
  }

  /** The Mac woke: what fell due while it slept is read once, spread over the first minute. */
  resume(): void {
    if (!this.asleep) return;
    this.asleep = false;
    const now = this.now();
    const overdue: string[] = [];
    for (const spec of this.board.widgets) {
      const run = this.run(spec.id);
      if (run.next !== null && run.next <= now && !inSightOnly(spec)) {
        run.why = 'slept';
        overdue.push(spec.id);
      }
    }
    this.spread(overdue);
    this.arm();
    this.changed();
  }

  /** Whether a window shows the dashboard now (Plan usage asks the providers only then). */
  inSight(): boolean {
    return this.shown();
  }

  /** Whether any window that is still open shows the dashboard. */
  private shown(): boolean {
    for (const key of this.visible) if (!this.deps.alive || this.deps.alive(key)) return true;
    return false;
  }

  /** A window shows the dashboard, or stops showing it. Shown again, what reads on `open` is read if its last value is old. */
  setVisible(key: string, on: boolean): void {
    const was = this.shown();
    if (on) this.visible.add(key);
    else this.visible.delete(key);
    if (was || !this.shown()) return;
    const now = this.now();
    for (const spec of this.board.widgets) {
      if (!onOf(spec).includes('open') && !inSightOnly(spec)) continue;
      const run = this.run(spec.id);
      const due = this.dueAfter(spec, run.at);
      // On opening, a value read within its floor is fresh enough; older ones are read now.
      const floorDue = run.at === null ? now : run.at + Math.min(intervalOf(spec), EVERY_MS.live * 6);
      if (onOf(spec).includes('open') && floorDue <= now) run.next = now;
      else if (inSightOnly(spec)) run.next = due === null ? null : Math.max(now, due);
    }
    this.arm();
  }

  /** Something happened that widgets may be read on: a turn ended, an agent's program said its plan's usage. */
  event(name: Extract<RefreshOn, `event:${string}`>): void {
    let later = false;
    for (const spec of this.board.widgets) {
      if (!onOf(spec).includes(name)) continue;
      if (inSightOnly(spec) && !this.shown()) continue;
      const run = this.run(spec.id);
      // Never more often than the floor of its sources; an event inside the floor is read when the floor has passed, not
      // dropped: a host that connects seconds after the board's first read and says its plan would otherwise leave the
      // meter empty until the widget's next time.
      const floor = Math.min(...spec.sources.map((source) => floorOfSource(source).ms));
      if (run.at !== null && this.now() - run.at < floor) {
        if (!run.reading) {
          run.next = Math.min(run.next ?? Number.POSITIVE_INFINITY, run.at + floor);
          later = true;
        } else run.again = true;
        continue;
      }
      this.enqueue(spec.id);
    }
    if (later) this.arm();
  }

  private run(id: string): Runtime {
    let run = this.runtime.get(id);
    if (!run) {
      run = { data: null, at: null, error: null, why: null, reading: false, next: null, notes: [], access: null, wrote: null, again: false };
      this.runtime.set(id, run);
    }
    return run;
  }

  /** When a widget last read at `at` is to be read again by the timer; null when it is read only by hand. Unread: now. */
  private dueAfter(spec: WidgetSpec, at: number | null): number | null {
    const refresh = spec.refresh;
    if (!onOf(spec).includes('schedule') && at !== null) return null;
    if (refresh.every === 'manual') return at === null && onOf(spec).includes('open') ? this.now() : null;
    if (at === null) return this.now();
    const pace = this.deps.pace && this.deps.pace > 1 ? this.deps.pace : 1;
    let due = refresh.every === '1d' && refresh.at && pace === 1 ? nextDaily(refresh.at, at, this.now(), refresh.days) : at + intervalOf(spec) / pace;
    if (refresh.between && !withinHours(refresh.between, due)) due = this.nextWithin(refresh.between, due);
    return due;
  }

  /** The first minute at or after `from` that lies inside `between`. */
  private nextWithin(between: string, from: number): number {
    const [start] = between.split('-') as [string, string];
    const [hour, minute] = start.split(':').map(Number) as [number, number];
    const day = new Date(from);
    day.setHours(hour, minute, 0, 0);
    if (day.getTime() < from) day.setDate(day.getDate() + 1);
    return day.getTime();
  }

  private spread(ids: readonly string[]): void {
    const now = this.now();
    ids.forEach((id, i) => {
      this.run(id).next = now + 2_000 + Math.floor((i * CATCH_UP_MS) / Math.max(1, ids.length));
    });
  }

  /** Whether the timer may read this widget now: allowed, awake, open, in sight when it must be, within its hours. */
  private eligible(spec: WidgetSpec): boolean {
    if (this.stopped || this.asleep || !this.started) return false;
    if (this.missing(spec) !== null) return false;
    if (inSightOnly(spec) && !this.shown()) return false;
    return withinHours(spec.refresh.between, this.now());
  }

  private arm(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    if (this.stopped || this.asleep || !this.started) return;
    let soonest = Number.POSITIVE_INFINITY;
    for (const spec of this.board.widgets) {
      const run = this.run(spec.id);
      if (run.next === null || run.reading || this.missing(spec) !== null || (inSightOnly(spec) && !this.shown())) continue;
      soonest = Math.min(soonest, run.next);
    }
    if (!Number.isFinite(soonest)) return;
    this.timer = this.timers.set(() => this.tick(), Math.min(2 ** 30, Math.max(0, soonest - this.now())));
  }

  private tick(): void {
    this.timer = null;
    const now = this.now();
    for (const spec of this.board.widgets) {
      const run = this.run(spec.id);
      if (run.next === null || run.next > now || run.reading) continue;
      if (this.eligible(spec)) this.enqueue(spec.id);
      else if (!withinHours(spec.refresh.between, now)) run.next = this.nextWithin(spec.refresh.between!, now);
    }
    this.arm();
  }

  private enqueue(id: string): void {
    if (this.stopped || this.asleep) return;
    const run = this.run(id);
    if (run.reading || this.queue.includes(id)) return;
    run.next = null;
    this.queue.push(id);
    this.pump();
  }

  /**
   * Starts what is queued. What reaches a host or runs one of the user's programs (gh's search shares 30 calls a minute)
   * goes two at a time; Mozel's own reads go at once.
   */
  private pump(): void {
    for (let i = 0; i < this.queue.length; ) {
      const id = this.queue[i]!;
      const spec = this.board.widgets.find((one) => one.id === id);
      const heavy = spec?.sources.some((source) => source.kind === 'program' || source.kind === 'web' || source.kind === 'mcp' || source.kind === 'agent' || source.kind === 'quotes') ?? false;
      if (heavy && this.running >= PARALLEL) {
        i += 1;
        continue;
      }
      this.queue.splice(i, 1);
      if (heavy) this.running += 1;
      void this.read(id).finally(() => {
        if (heavy) this.running -= 1;
        this.pump();
      });
    }
  }

  /** What a source reads, as one key: two widgets that read the same thing for the same projects share one read. */
  private keyOf(source: Source, projects: ReadonlyArray<{ folder: string }>): string {
    const what: Record<string, unknown> = { ...source };
    delete what['id'];
    return JSON.stringify([what, projects.map((project) => project.folder)]);
  }

  /** Reads a widget's sources once and shapes what they gave (two widgets that read the same thing share one read). */
  private async gather(spec: WidgetSpec): Promise<WidgetData> {
    const id = spec.id;
    const projects = this.deps.projects(spec.projects);
    const reads = new Map<string, Read>();
    let given: WidgetData | null = null;
    for (const source of spec.sources) {
      const key = this.keyOf(source, projects);
      let pending = this.inflight.get(key);
      const own = !pending;
      if (!pending) {
        const memo = (this.memo[key] ??= {});
        pending = withTimeout(this.deps.read(source, spec, { projects, memo }), READ_TIMEOUT_MS);
        this.inflight.set(key, pending);
        const done = (): void => void this.inflight.delete(key);
        pending.then(done, done);
      }
      let outcome: ReadOutcome;
      try {
        outcome = await pending;
      } catch (error) {
        // What was tried is said also when it failed (a reader carries it on its error).
        const tried = (error as { activity?: unknown }).activity;
        if (own && Array.isArray(tried)) for (const entry of tried as NonNullable<ReadOutcome['activity']>) this.log({ ...entry, at: this.now(), widgetId: id, title: spec.title });
        throw error;
      }
      // The Activity says each read once, under the widget that asked for it.
      if (own) for (const entry of outcome.activity ?? []) this.log({ ...entry, at: this.now(), widgetId: id, title: spec.title });
      if (outcome.data) given = outcome.data;
      if (outcome.read) reads.set(source.id, outcome.read);
    }
    return given ?? shapeOf(spec, reads, this.now());
  }

  private async read(id: string): Promise<void> {
    const spec = this.board.widgets.find((one) => one.id === id);
    if (!spec || this.missing(spec) !== null || this.stopped) return;
    const run = this.run(id);
    run.reading = true;
    this.changed();
    const started = this.now();
    try {
      run.data = await this.gather(spec);
      run.at = this.now();
      run.error = null;
      run.why = null;
      run.access = null;
    } catch (error) {
      if (error instanceof AccessRefused) {
        // macOS does not let it be read: nothing of what it showed stays, and its face says where macOS stands.
        run.access = { service: error.service, status: error.status };
        run.data = null;
        run.at = null;
        run.error = null;
      } else run.error = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200) || 'It could not be read';
    } finally {
      run.reading = false;
      if (!this.stopped) {
        const due = this.dueAfter(spec, run.error === null ? run.at : started);
        run.next = due === null ? null : Math.max(due, this.now() + 1_000);
        // Not allowed by macOS: not asked again by the timer; read again when the board is opened, or after a press.
        if (run.access) run.next = null;
        if (run.again) {
          run.again = false;
          run.next = this.now();
        }
        this.saveCache();
        this.arm();
        this.changed();
      }
    }
  }

  private log(entry: ActivityEntry): void {
    this.activity.push(entry);
    const since = this.now() - ACTIVITY_DAYS * 86_400_000;
    if (this.activity.length > ACTIVITY_MAX || (this.activity[0]?.at ?? since) < since) this.activity = this.activity.filter((one) => one.at >= since).slice(-ACTIVITY_MAX);
  }

  // ----- approvals ---------------------------------------------------------------------------------------------------

  /**
   * The first thing a widget must be allowed that is not yet, with its question: a host, a program, a server, a folder;
   * then a model's run, whose approval holds only while what it allowed is the same (its hash).
   */
  private missing(spec: WidgetSpec): { key: string; says: string } | null {
    const { keys, model } = permissionsOf(spec);
    for (const key of keys) if (this.approvals[key] === undefined) return { key, says: approvalAsks(key, spec.refresh.every) };
    if (model && this.approvals[model.key]?.hash !== model.hash) return { key: model.key, says: approvalAsks(model.key, spec.refresh.every) };
    return null;
  }

  /** The user allowed something (on a widget's face): every widget that waited for it is read now. */
  approve(key: string): void {
    const asking = this.board.widgets.filter((spec) => {
      const { keys, model } = permissionsOf(spec);
      return keys.includes(key) || model?.key === key;
    });
    if (asking.length === 0) throw new Error('No widget asks for that');
    const model = key.startsWith('run:') ? permissionsOf(asking[0]!).model : null;
    this.approvals[key] = { at: this.now(), ...(model ? { hash: model.hash } : {}) };
    this.saveBoard();
    for (const spec of asking) if (this.missing(spec) === null && (!inSightOnly(spec) || this.shown())) this.enqueue(spec.id);
    this.changed();
  }

  // ----- what the page changes ---------------------------------------------------------------------------------------

  /** Read now (the back's Refresh Now, an error's Try Again): not before it is allowed. */
  refresh(id: string): void {
    const spec = this.spec(id);
    if (this.missing(spec) !== null) throw new Error('Allow it first: it asks on its face');
    this.enqueue(id);
  }

  /**
   * The board's places and sizes (a drag, the size handle, a size from a menu, a key, an undo): every
   * part once, each at a size its form is offered and at its cell on a grid of `columns` columns, inside the grid and
   * overlapping no other. Kept as they are: nothing is packed. Anything else (a part missing or twice, one not on the
   * board, a size it is not offered, a cell past the edge, two that overlap) is refused whole, and nothing is changed
   * then. The lock is the page's: an undo still goes through it.
   */
  arrange(columns: number, parts: ReadonlyArray<{ id: string; size: Size; col: number; row: number }>): void {
    const ids = this.board.order;
    if (!Number.isInteger(columns) || columns < 1 || columns > 12) throw new Error('A grid of 1 to 12 columns');
    if (parts.length !== ids.length || new Set(parts.map((part) => part.id)).size !== parts.length) throw new Error('Every part of the board, each once');
    const cells: Cells = {};
    for (const { id, size, col, row } of parts) {
      if (!ids.includes(id)) throw new Error('That is not on the board');
      if (!sizesOf(this.board, id).includes(size)) throw new Error(`${id === LAUNCHER_ID ? 'The Launcher' : 'It'} is not offered that size`);
      const cell: Cell = { col, row, ...spanIn(size, columns) };
      if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || row >= ROWS_MAX || col + cell.cols > columns) throw new Error('A part stands past the edge of the board');
      if (Object.values(cells).some((other) => cellsOverlap(other, cell))) throw new Error('Two parts stand on the same cell');
      cells[id] = cell;
    }
    for (const { id, size } of parts) {
      if (id === LAUNCHER_ID) this.board.launcher = { size: size as LauncherSize };
      else {
        const spec = this.board.widgets.find((one) => one.id === id)!;
        spec.layout = { ...spec.layout, size };
      }
    }
    this.keepCells(cells, columns);
    this.saveBoard();
    this.changed();
  }

  /**
   * A board with no places yet (one of an older Mozel, a preset just applied) placed as it is drawn: its order packed at
   * the columns of the first window that shows it, and kept from then on. A board that has places is left as it is.
   */
  placeFirst(columns: number): void {
    if (this.board.grid !== null) return;
    if (!Number.isInteger(columns) || columns < 1 || columns > 12) throw new Error('A grid of 1 to 12 columns');
    this.keepCells(cellsOfBoard(this.board, columns), columns);
    this.saveBoard();
    this.changed();
  }

  /** The board's places as these cells, at this column count; its order the reading order. */
  private keepCells(cells: Cells, columns: number): void {
    this.board.grid = { columns, spots: spotsOf(cells) };
    this.board.order = readingOrder(this.board.grid.spots);
  }

  /** ⋯ › Lock Layout: moving and sizing are off on every window's board until it is unlocked. Kept in the board's file. */
  setLocked(on: boolean): void {
    if (this.board.locked === on) return;
    this.board.locked = on;
    this.saveBoard();
    this.changed();
  }

  /** A widget's interval (its back's chips). Faster than its sources may be read is raised to their floor, and said. */
  setRefresh(id: string, every: Refresh['every']): void {
    this.replace(id, (spec) => ({ ...spec, refresh: { ...spec.refresh, every, ...(every === '1d' ? { at: spec.refresh.at ?? '08:00' } : {}) } }), (spec) => {
      if (every !== '1d') delete spec.refresh.at;
    });
  }

  /** A widget's projects (its back's chips). */
  setProjects(id: string, projects: Projects): void {
    this.replace(id, (spec) => ({ ...spec, projects }));
  }

  /**
   * The lists a to-do widget shows, or the calendars an agenda shows (its back's chips): none named is every one. Read
   * again at once, so that the face shows what was chosen.
   */
  setLists(id: string, chosen: readonly string[]): void {
    const spec = this.spec(id);
    if (!spec.sources.some((source) => source.kind === 'todos' || source.kind === 'calendar')) throw new Error('This widget shows no lists');
    this.replace(id, (one) => ({ ...one, sources: one.sources.map((source) => (source.kind === 'todos' ? { ...source, lists: [...chosen] } : source.kind === 'calendar' ? { ...source, calendars: [...chosen] } : source)) }));
    this.readSoon(id);
  }

  /**
   * What a to-do widget shows (due by today, within the week, all) or a calendar's view (by its box, or named): its back's
   * Show or View row. Nothing is read again: the face draws what it has.
   */
  setShow(id: string, show: string): void {
    const spec = this.spec(id);
    if (spec.view.mode !== 'todo' && spec.view.mode !== 'agenda') throw new Error('This widget has no views to choose from');
    this.replace(id, (one) => ({ ...one, view: { ...one.view, show: show as NonNullable<WidgetSpec['view']['show']> } }));
  }

  /** Read again now, or as soon as the read under way ends. */
  private readSoon(id: string): void {
    const run = this.run(id);
    if (run.reading) run.again = true;
    else this.enqueue(id);
  }

  /** Whether a widget shows a row with this key now: a page names only what it was shown. */
  private shows(id: string, key: string): boolean {
    const data = this.run(id).data;
    return data?.shape === 'items' && data.items.some((item) => item.key === key);
  }

  /**
   * A change the user pressed on a to-do or calendar widget (a to-do ticked or added, one of Mozel's own deleted, an
   * event of Mozel's own added). Done at once, logged in the Activity, the widget read again; a failure is said on its
   * face in one line. What a press names must be a row the widget shows. A ticked or deleted row is changed in what
   * the widget shows before it is read again, so that it does not go back for a moment.
   */
  async act(id: string, action: AgendaAction): Promise<void> {
    const spec = this.spec(id);
    const agenda = this.deps.agenda;
    if (!agenda || !spec.sources.some((source) => source.kind === 'todos' || source.kind === 'calendar')) throw new Error('This widget changes nothing');
    if ((action.kind === 'done' || action.kind === 'delete' || action.kind === 'rename' || action.kind === 'due') && !this.shows(id, action.key)) throw new Error('That row is not on the widget any more');
    const run = this.run(id);
    const started = this.now();
    try {
      const { what } = await agenda.act(spec, action);
      this.log({ at: this.now(), widgetId: id, title: spec.title, kind: 'write', what, ms: this.now() - started, bytes: null, ok: true, note: '' });
      run.wrote = null;
      if (run.data?.shape === 'items' && (action.kind === 'done' || action.kind === 'delete' || action.kind === 'rename' || action.kind === 'due')) {
        const key = action.key;
        const changed = (item: Item): Item => {
          if (action.kind === 'done') return { ...item, done: action.done };
          if (action.kind === 'rename') return { ...item, title: action.title.replace(/\s+/g, ' ').trim().slice(0, 120) || item.title };
          if (action.kind !== 'due') return item;
          // A time of day the to-do had stays on its new day (as Reminders keeps it).
          const rest = { ...item };
          delete rest.time;
          delete rest.allDay;
          if (action.due === null) return rest;
          const was = item.time && !item.allDay ? new Date(item.time) : null;
          const [y, m, d] = action.due.split('-').map(Number) as [number, number, number];
          return was ? { ...rest, time: new Date(y, m - 1, d, was.getHours(), was.getMinutes()).toISOString(), allDay: false } : { ...rest, time: action.due, allDay: true };
        };
        run.data = { ...run.data, items: action.kind === 'delete' ? run.data.items.filter((item) => item.key !== key) : run.data.items.map((item) => (item.key === key ? changed(item) : item)) };
      }
    } catch (error) {
      const says = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200) || 'It could not be done';
      const named = action.kind === 'done' || action.kind === 'delete' || action.kind === 'rename' || action.kind === 'due' ? (run.data?.shape === 'items' ? run.data.items.find((item) => item.key === action.key)?.title : undefined) : action.title.trim();
      const verb = action.kind === 'done' ? (action.done ? 'completed' : 'marked not done') : action.kind === 'delete' ? 'deleted' : action.kind === 'rename' ? 'renamed' : action.kind === 'due' ? 'given another day' : 'added';
      this.log({ at: this.now(), widgetId: id, title: spec.title, kind: 'write', what: `Not ${verb} “${(named ?? 'it').slice(0, 300)}”`, ms: this.now() - started, bytes: null, ok: false, note: says });
      const could = action.kind === 'done' ? (action.done ? 'Could not complete it' : 'Could not mark it not done') : action.kind === 'delete' ? 'Could not delete it' : action.kind === 'rename' ? 'Could not rename it' : action.kind === 'due' ? 'Could not change its date' : 'Could not add it';
      run.wrote = { says: `${could}: ${says}`, at: this.now() };
    }
    this.saveCache();
    this.readSoon(id);
    this.changed();
  }

  /**
   * The user pressed Allow on a widget whose service macOS has not been asked for: macOS asks now (its own question, in
   * Mozel's name), and every widget of that service is read again with its answer.
   */
  async requestAccess(id: string): Promise<void> {
    const run = this.run(id);
    this.spec(id);
    if (!this.deps.agenda || run.access?.status !== 'not-determined') throw new Error('There is nothing to ask macOS for');
    const service = run.access.service;
    // macOS's question is up: a second press (here or on the other widget of the service) asks nothing more.
    if (this.asking.has(service)) return;
    this.asking.add(service);
    try {
      await this.deps.agenda.request(service);
    } finally {
      this.asking.delete(service);
    }
    for (const spec of this.board.widgets) {
      const other = this.run(spec.id);
      if (other.access?.service !== service) continue;
      other.access = null;
      this.readSoon(spec.id);
    }
    this.changed();
  }

  /** An event the widget shows, opened in Calendar. */
  async openEvent(id: string, key: string): Promise<void> {
    if (!this.deps.agenda || !this.shows(id, key)) throw new Error('That event is not on the widget any more');
    await this.deps.agenda.openEvent(key);
  }

  /** A to-do the widget shows, opened in Reminders. */
  async openTodo(id: string, key: string): Promise<void> {
    if (!this.deps.agenda?.openTodo || !this.shows(id, key)) throw new Error('That to-do is not on the widget any more');
    await this.deps.agenda.openTodo(key);
  }

  /** System Settings at the pane of the service a widget is refused (denied by the user). */
  async openPrivacy(id: string): Promise<void> {
    const service = this.run(id).access?.service;
    if (!this.deps.agenda || !service) throw new Error('This widget is not refused anything');
    await this.deps.agenda.openPrivacy(service);
  }

  private replace(id: string, change: (spec: WidgetSpec) => WidgetSpec, tidy?: (spec: WidgetSpec) => void): void {
    const spec = this.spec(id);
    const next = change(structuredClone(spec));
    tidy?.(next);
    const checked = checkWidget(next, { allowTest: this.deps.allowTest ?? false });
    if (!checked.ok) throw new Error(checked.errors[0]?.message ?? 'That does not fit the widget');
    this.board.widgets = this.board.widgets.map((one) => (one.id === id ? checked.value : one));
    this.saveBoard();
    const run = this.run(id);
    run.notes = checked.notes.map((note) => note.replace(/^[^:]*:\s*/, ''));
    const due = this.dueAfter(checked.value, run.at);
    run.next = due === null ? null : Math.max(due, this.now());
    this.arm();
    this.changed();
  }

  /**
   * Takes a widget off the board (the Launcher stays: it is the board's own); its cells stay empty. What it was
   * (its spec, its place, its last values) is kept until Mozel quits, so that Undo can put it back as it was.
   */
  remove(id: string): void {
    if (id === LAUNCHER_ID) throw new Error('The Launcher stays on the board');
    const spec = this.spec(id);
    this.removed.set(id, { spec, index: this.board.order.indexOf(id), spot: this.board.grid?.spots[id] ?? null, run: this.runtime.get(id) ?? null });
    this.board.widgets = this.board.widgets.filter((one) => one.id !== id);
    this.board.order = this.board.order.filter((one) => one !== id);
    if (this.board.grid) {
      const spots = { ...this.board.grid.spots };
      delete spots[id];
      this.board.grid = { ...this.board.grid, spots };
    }
    this.runtime.delete(id);
    this.saveBoard();
    this.saveCache();
    this.arm();
    this.changed();
  }

  /** Undo of a removal: the widget back as it was, at its place in the order. Only what this Mozel took off since it started can come back. */
  restore(id: string): void {
    const kept = this.removed.get(id);
    if (!kept) throw new Error('There is nothing of that widget to put back');
    if (this.board.widgets.some((one) => one.id === id)) throw new Error('It is on the board already');
    this.removed.delete(id);
    this.board.widgets = [...this.board.widgets, kept.spec];
    // Back on the cell it stood on (what came onto it since moves down: the landing rule), or into the order where it was.
    if (this.board.grid) this.land(id, kept.spot ?? undefined, this.board.grid.columns);
    else this.board.order = insertAt(this.board.order, id, kept.index);
    if (kept.run) this.runtime.set(id, { ...kept.run, reading: false, again: false });
    const run = this.run(id);
    const due = this.dueAfter(kept.spec, run.at);
    run.next = due === null ? this.now() : Math.max(due, this.now());
    this.saveBoard();
    this.arm();
    this.changed();
  }

  /**
   * Puts one of Mozel's own widgets on the board at its own size: on the cell `at` names (where the board was
   * double-clicked, or a row of the catalogue was dropped), else at the left under every part.
   */
  add(id: string, at?: At): void {
    const spec = BUILT_IN.find((one) => one.id === id);
    if (!spec) throw new Error('Mozel has no such widget');
    if (this.board.widgets.some((one) => one.id === id)) throw new Error('It is on the board already');
    this.put(structuredClone(spec), at);
  }

  /**
   * The part `id` (on the board's widgets or the Launcher, not yet in its places) put at `spot`, landing by the landing
   * rule (`place`: the same size trades places, else what is in the way moves down), else at the left under every part.
   * The board is placed at `columns` from then on (as it is drawn there: `fit`).
   */
  private land(id: string, spot: Spot | undefined, columns: number): void {
    const without = { ...this.board, order: this.board.order.filter((one) => one !== id) };
    const base = cellsOfBoard(without, columns);
    const span = spanIn(id === LAUNCHER_ID ? this.board.launcher.size : this.spec(id).layout.size, columns);
    const cells = spot ? place(base, id, spot, span, columns) : { ...base, [id]: { ...below(base), ...span } };
    this.keepCells(cells, columns);
  }

  /** A widget of the user's own on the board (a Note, Links, or one the AI made), checked first; at `at` or under the rest. */
  private put(raw: unknown, at?: At): string {
    if (this.board.widgets.length >= 60) throw new Error('The board holds 60 widgets at most');
    const checked = checkWidget(raw, { allowTest: this.deps.allowTest ?? false });
    if (!checked.ok) throw new Error(checked.errors.slice(0, 3).map((error) => `${error.path.replace(/^\$\.?/, '') || 'it'}: ${error.message}`).join('; '));
    const spec = checked.value;
    if (this.board.widgets.some((one) => one.id === spec.id)) throw new Error('It is on the board already');
    this.removed.delete(spec.id);
    this.board.widgets = [...this.board.widgets, spec];
    // A board with places gets a place for it; one with none yet takes it at the end of its order (packed as before).
    if (at || this.board.grid) this.land(spec.id, at, at?.columns ?? this.board.grid!.columns);
    else this.board.order = [...this.board.order, spec.id];
    const run = this.run(spec.id);
    run.notes = checked.notes.map((note) => note.replace(/^[^:]*:\s*/, ''));
    this.saveBoard();
    run.next = this.now();
    this.arm();
    this.changed();
    return spec.id;
  }

  /** A Note or Links of the user's own words, made at once (nothing is asked of an AI): its id. */
  create(what: { kind: 'note'; title: string; text: string; size: Size } | { kind: 'links'; title: string; links: Array<{ title: string; url: string }>; size: Size }, at?: At): string {
    const id = this.freshId();
    return this.put(what.kind === 'note' ? noteSpec(id, what.title, what.text, what.size) : linksSpec(id, what.title, what.links, what.size), at);
  }

  /**
   * A widget's title, a Note's words, Links' addresses (its back's Edit place): checked as any change is, then drawn
   * again at once.
   */
  configure(id: string, change: { title?: string; text?: string; links?: Array<{ title: string; url: string }> }): void {
    const spec = this.spec(id);
    if (change.text !== undefined && !spec.sources.some((source) => source.kind === 'note')) throw new Error('This widget holds no words of yours');
    if (change.links !== undefined && !spec.sources.some((source) => source.kind === 'links')) throw new Error('This widget holds no links of yours');
    this.replace(id, (one) => ({
      ...one,
      ...(change.title !== undefined ? { title: change.title.trim().slice(0, 60) || one.title } : {}),
      sources: one.sources.map((source) => (source.kind === 'note' && change.text !== undefined ? { ...source, text: change.text } : source.kind === 'links' && change.links !== undefined ? { ...source, links: change.links } : source)),
    }));
    if (change.text !== undefined || change.links !== undefined) this.readSoon(id);
  }

  /**
   * New Widget…, its first half: the user's words, a size and a kind, asked of the AI the user chose for
   * dashboard widgets through its host (one short thread, settled and archived: main/mozel-ai.ts). Its answer is checked
   * as any widget is; what does not fit is said in the check's words. What passes is not put on the board: it is kept
   * as the one proposal and shown as a preview, read once for it when nothing must be allowed first and no model would
   * run (else made-up values in its shape). The ask, and the preview's read, are in the Activity. One at a time.
   */
  async propose(words: string, size: Size, template: Template): Promise<WidgetProposal> {
    if (!this.deps.make) throw new Error('This build of Mozel cannot make widgets');
    if (this.making) throw new Error('A widget is being made already');
    this.making = true;
    this.proposal = null;
    const id = this.freshId();
    const started = this.now();
    try {
      let answer: unknown;
      let by = 'Mozel’s own AI';
      try {
        const made = await this.deps.make({ title: `Mozel asks: a widget (${words.trim().slice(0, 40)})`, prompt: makePrompt(words, size, template), shape: MAKE_SHAPE, what: 'a widget' });
        answer = made.answer;
        by = made.by;
      } catch (error) {
        const says = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 300);
        this.log({ at: this.now(), widgetId: id, title: 'New widget', kind: 'model', what: `${by} · a new widget`, ms: this.now() - started, bytes: null, ok: false, note: says.slice(0, 160) });
        throw new Error(says, { cause: error });
      }
      this.log({ at: this.now(), widgetId: id, title: 'New widget', kind: 'model', what: `${by} · a new widget`, ms: this.now() - started, bytes: null, ok: true, note: '' });
      const checked = checkWidget(madeWidget(answer, { id, size, words, template }), { allowTest: this.deps.allowTest ?? false });
      if (!checked.ok) throw new Error(`The widget ${by} made does not fit: ${checked.errors.slice(0, 3).map((error) => `${error.path.replace(/^\$\.?/, '') || 'it'}: ${error.message}`).join('; ')}`);
      const spec = checked.value;
      const notes = checked.notes.map((note) => note.replace(/^[^:]*:\s*/, ''));
      const ask = this.missing(spec);
      // Read for the preview only with every leave it needs given already, and never what runs a model or the user's AI.
      const readable = ask === null && !spec.sources.some((source) => source.kind === 'quotes' || source.kind === 'agent');
      let data: WidgetData | null = null;
      let error: string | null = null;
      if (readable)
        try {
          data = await this.gather(spec);
        } catch (failure) {
          error = (failure instanceof Error ? failure.message : String(failure)).split('\n')[0]!.slice(0, 200) || 'It could not be read';
        }
      this.proposal = { spec, data, at: data ? this.now() : null, notes };
      return { spec, data: data ?? sampleOf(spec, new Date(this.now()).toISOString()), sample: data === null, ask, error, notes, by };
    } finally {
      this.making = false;
    }
  }

  /**
   * New Widget…, its second half: the proposal put on the board (at `at`, or under the rest), with what the preview read
   * as its first values. Only the proposal last made can be added, once.
   */
  adopt(id: string, at?: At): string {
    const proposal = this.proposal;
    if (!proposal || proposal.spec.id !== id) throw new Error('That widget is no longer proposed: make it again');
    this.proposal = null;
    const made = this.put(proposal.spec, at);
    if (proposal.data) {
      const run = this.run(made);
      run.data = proposal.data;
      run.at = proposal.at;
      this.changed();
    }
    return made;
  }

  /** New Widget…'s Cancel (or Change Words): the proposal is dropped, and nothing was added. */
  discard(id: string): void {
    if (this.proposal?.spec.id === id) this.proposal = null;
  }

  // ----- the gallery -------------------------------------------------------------------------------------------------

  /** Whether an id is taken by a widget on the board or one taken off since Mozel started. */
  private taken(id: string): boolean {
    return this.board.widgets.some((one) => one.id === id) || this.removed.has(id) || this.proposal?.spec.id === id;
  }

  /**
   * A dashboard preset (Mozel's, or one of the user's own, `d-last` among them) put in place of the board. The board
   * before is kept as `d-last` ("Your last board", in the file): applying that puts it back, and the board it replaces
   * becomes `d-last` in turn, so that Undo and Redo are the same press. Widgets of the board before that are not on the
   * new one stop being read. Returns what was applied, in words.
   */
  apply(id: string): { name: string } {
    const preset = BOARD_PRESETS.find((one) => one.id === id);
    const saved = this.gallery.boards.find((one) => one.id === id);
    if (!preset && !saved) throw new Error('There is no such dashboard');
    const next = preset ? boardOfPreset(preset, () => freshId('w-u-', (one) => this.taken(one))) : structuredClone(saved!.board);
    // Checked as any board is (a saved one was checked when it was read; Mozel's own are checked here too).
    const checked = checkBoard(next, { allowTest: this.deps.allowTest ?? false });
    if (!checked.ok) throw new Error(checked.errors[0]?.message ?? 'That dashboard does not fit');
    const name = id === LAST_BOARD ? 'Your last board' : (preset?.name ?? saved!.name);
    const before: SavedBoard = { id: LAST_BOARD, name: id === LAST_BOARD ? `Before you put back “${this.lastName}”` : `Before “${name}”`, at: this.now(), board: structuredClone(this.board) };
    if (id !== LAST_BOARD) this.lastName = name;
    this.board = { ...checked.value, locked: false };
    this.gallery.boards = [...this.gallery.boards.filter((one) => one.id !== LAST_BOARD), before];
    this.removed.clear();
    for (const key of [...this.runtime.keys()]) if (!this.board.widgets.some((one) => one.id === key)) this.runtime.delete(key);
    const now = this.now();
    for (const spec of this.board.widgets) {
      const run = this.run(spec.id);
      const due = this.dueAfter(spec, run.at);
      run.next = due === null ? null : Math.max(due, now);
    }
    this.saveBoard();
    this.saveCache();
    this.arm();
    this.changed();
    return { name };
  }

  /** The board as it stands, kept as a dashboard of the user's own under a name: its id. */
  saveBoardAs(name: string): string {
    const mine = this.gallery.boards.filter((one) => one.id !== LAST_BOARD);
    if (mine.length >= SAVED_MAX) throw new Error(`The gallery keeps ${SAVED_MAX} dashboards of your own: delete one first`);
    const id = freshId('d-u-', (one) => this.gallery.boards.some((b) => b.id === one) || this.deleted.has(one));
    this.gallery.boards = [...this.gallery.boards, { id, name: cleanName(name, 'My dashboard'), at: this.now(), board: structuredClone(this.board) }];
    this.saveBoard();
    this.changed();
    return id;
  }

  /** A widget on the board kept as a catalogue entry of the user's own (its back's Save to Widgets): its id. */
  saveWidget(widgetId: string, name?: string): string {
    const spec = this.spec(widgetId);
    if (this.gallery.widgets.length >= SAVED_MAX) throw new Error(`The gallery keeps ${SAVED_MAX} widgets of your own: delete one first`);
    const id = freshId('c-u-', (one) => this.gallery.widgets.some((w) => w.id === one) || this.deleted.has(one));
    this.gallery.widgets = [...this.gallery.widgets, { id, name: cleanName(name ?? spec.title, spec.title), at: this.now(), spec: structuredClone(spec) }];
    this.saveBoard();
    this.changed();
    return id;
  }

  /**
   * A catalogue entry (Mozel's own, a ready-made one, or one of the user's own) on the board, at `at` or under the rest:
   * Mozel's own once, under its id; the rest anew. A ticker takes the symbols and the pace the user chose.
   */
  addEntry(entryId: string, options: { at?: At; size?: Size; title?: string; symbols?: string[]; every?: Refresh['every'] } = {}): string {
    const saved = this.gallery.widgets.find((one) => one.id === entryId);
    const entry = CATALOG.find((one) => one.id === entryId) ?? (saved ? { own: false, spec: saved.spec } : null);
    if (!entry) throw new Error('The gallery has no such widget');
    if (entry.own && this.board.widgets.some((one) => one.id === entry.spec.id)) throw new Error('It is on the board already');
    let spec = specOfEntry(entry, () => freshId('w-u-', (one) => this.taken(one)), options.size);
    const quotes = spec.sources[0]?.kind === 'quotes' ? spec.sources[0] : null;
    if (quotes) {
      spec = stocksSpec(spec.id, options.title ?? spec.title, options.symbols ?? quotes.symbols, spec.layout.size, options.every ?? spec.refresh.every);
    } else if (options.symbols) throw new Error('Only a ticker takes symbols');
    return this.put(spec, options.at);
  }

  /** Mozel's preset hidden from the gallery (never deleted: it can be shown again), or one of the user's own deleted. */
  removeEntry(id: string): void {
    const board = this.gallery.boards.find((one) => one.id === id);
    const widget = this.gallery.widgets.find((one) => one.id === id);
    if (board) {
      this.gallery.boards = this.gallery.boards.filter((one) => one.id !== id);
      this.deleted.set(id, { kind: 'board', saved: board });
    } else if (widget) {
      this.gallery.widgets = this.gallery.widgets.filter((one) => one.id !== id);
      this.deleted.set(id, { kind: 'widget', saved: widget });
    } else if (BOARD_PRESETS.some((one) => one.id === id) || CATALOG.some((one) => one.id === id)) {
      if (!this.gallery.hidden.includes(id)) this.gallery.hidden = [...this.gallery.hidden, id];
    } else throw new Error('The gallery has no such preset');
    this.saveBoard();
    this.changed();
  }

  /** Undo of a removal from the gallery: Mozel's preset shown again, or the user's own put back as it was. */
  restoreEntry(id: string): void {
    const kept = this.deleted.get(id);
    if (kept) {
      this.deleted.delete(id);
      if (kept.kind === 'board') this.gallery.boards = [...this.gallery.boards.filter((one) => one.id !== id), kept.saved];
      else this.gallery.widgets = [...this.gallery.widgets.filter((one) => one.id !== id), kept.saved];
    } else if (this.gallery.hidden.includes(id)) this.gallery.hidden = this.gallery.hidden.filter((one) => one !== id);
    else throw new Error('There is nothing of that preset to put back');
    this.saveBoard();
    this.changed();
  }

  /** Every preset of Mozel's the user hid, shown again. */
  showHidden(): void {
    if (this.gallery.hidden.length === 0) return;
    this.gallery.hidden = [];
    this.saveBoard();
    this.changed();
  }

  /**
   * A ticker's symbols (its back): checked as any change is, read again at once. The closes read of the symbols it keeps
   * go with them: what a read keeps is kept by what it reads, and the symbols are part of that.
   */
  setQuotes(id: string, change: { symbols?: string[] }): void {
    const spec = this.spec(id);
    const source = spec.sources[0];
    if (source?.kind !== 'quotes') throw new Error('This widget shows no prices');
    const projects = this.deps.projects(spec.projects);
    const kept = this.memo[this.keyOf(source, projects)]?.['history'];
    this.replace(id, (one) => ({ ...one, sources: [{ ...source, symbols: change.symbols ?? source.symbols }] }));
    const next = this.spec(id).sources[0];
    if (next?.kind === 'quotes' && kept && typeof kept === 'object' && !Array.isArray(kept)) {
      const memo = (this.memo[this.keyOf(next, projects)] ??= {});
      const histories = memo['history'] && typeof memo['history'] === 'object' && !Array.isArray(memo['history']) ? (memo['history'] as Record<string, unknown>) : {};
      for (const symbol of next.symbols) if (histories[symbol] === undefined && (kept as Record<string, unknown>)[symbol] !== undefined) histories[symbol] = (kept as Record<string, unknown>)[symbol];
      memo['history'] = histories;
    }
    this.readSoon(id);
  }

  /**
   * The period a ticker shows (its switch): saved with the widget. What it read already holds the period: drawn at
   * once, nothing asked. It does not: one ask, now (or when the read under way ends), and no second ask for the same
   * period within the floor of fifteen minutes; the face says "Asking…" meanwhile, and afterwards what it has.
   */
  setPeriod(id: string, period: QuotePeriod): void {
    const spec = this.spec(id);
    if (spec.sources[0]?.kind !== 'quotes' || spec.view.form !== 'sparkline') throw new Error('This widget shows no prices');
    if ((spec.view.period ?? '3M') === period) return;
    this.replace(id, (one) => ({ ...one, view: { ...one.view, period } }));
    const data = this.run(id).data;
    const now = this.now();
    if (data?.shape === 'series' && seriesCovers(data, period, now)) return;
    if (this.missing(spec) !== null) return;
    const key = `${id} ${period}`;
    if (now - (this.periodAsks.get(key) ?? Number.NEGATIVE_INFINITY) < QUOTES_FLOOR / (this.deps.pace && this.deps.pace > 1 ? this.deps.pace : 1)) return;
    this.periodAsks.set(key, now);
    this.readSoon(id);
  }

  /** An id no widget on the board or taken off has. */
  private freshId(): string {
    for (;;) {
      const id = userWidgetId();
      if (!this.taken(id)) return id;
    }
  }

  private spec(id: string): WidgetSpec {
    const spec = this.board.widgets.find((one) => one.id === id);
    if (!spec) throw new Error('That widget is not on the board');
    return spec;
  }

  // ----- what the page is told ---------------------------------------------------------------------------------------

  view(): DashboardView {
    const states: Record<string, WidgetState> = {};
    for (const spec of this.board.widgets) {
      const run = this.run(spec.id);
      states[spec.id] = { id: spec.id, data: run.data, at: run.at, reading: run.reading, error: run.error, why: run.why, ask: this.missing(spec), notes: run.notes, access: run.access, wrote: run.wrote };
    }
    const agenda = this.deps.agenda?.choices();
    const linkIcons: Record<string, string> = {};
    if (this.deps.siteIcon)
      for (const spec of this.board.widgets)
        for (const source of spec.sources)
          if (source.kind === 'links')
            for (const link of source.links) {
              const icon = this.deps.siteIcon(link.url);
              if (icon) linkIcons[link.url] = icon;
            }
    return { board: structuredClone(this.board), states, approved: Object.keys(this.approvals), projects: this.deps.allProjects(), ...(agenda ? { agenda } : {}), gallery: galleryView(this.gallery, this.board), ...(Object.keys(linkIcons).length > 0 ? { linkIcons } : {}) };
  }

  /** The widgets on the board, by id and title (what an agent is told of the dashboard, decision 0018). */
  widgetsOnBoard(): Array<{ id: string; title: string }> {
    return this.board.widgets.map((spec) => ({ id: spec.id, title: spec.title }));
  }

  /**
   * A line of the Activity for something done outside the widgets (an agent's change of Mozel's window, decision 0018 D3):
   * kept and shown as the widgets' own lines are, under its own "for".
   */
  note(entry: Omit<ActivityEntry, 'at'>): void {
    this.log({ ...entry, at: this.now() });
    this.saveCache();
  }

  /** The Activity, newest first. */
  activityLog(): ActivityEntry[] {
    return [...this.activity].reverse();
  }

  private changed(): void {
    this.deps.changed(this.view());
  }
}

/** The order with `id` put in at `index` (kept within it). */
function insertAt(order: readonly string[], id: string, index: number): string[] {
  const rest = order.filter((one) => one !== id);
  const at = Math.max(0, Math.min(rest.length, Math.round(index)));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('It took too long to answer')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
