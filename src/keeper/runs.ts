// A run: one program of one conversation, held by the keeper. Its driver is main/agent/claude-driver.ts with
// `usageByCaller` (plan usage is asked only when Mozel says so): frames in, events out, and the program's own control
// requests answered here. Each event is withheld where needed, journaled, then sent to the Mozel that follows the run.
// `runs/<run>/run.json` records what the run is and its state; it is the conversation's lock while the keeper holds it.

import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentCatalog, AgentEvent, OutputTail } from '../shared/agent.ts';
import type { RunInfo, ToKeeper } from '../shared/keeper-wire.ts';
import { claudeDriver } from '../main/agent/claude-driver.ts';
import type { AgentImage, DriverSession } from '../main/agent/driver.ts';
import { isLockedProgram, parseProcessLine, type WriterLock } from '../main/agent/writer-lock.ts';
import { Journal, readJournal, Withholder, type JournalLine } from './journal.ts';

/** An image a message names is read only from the conversation's own files folder, and only up to this size. */
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** A run's folder is removed this long after the run ended and its last event was acknowledged. */
export const RUN_KEPT_MS = 24 * 60 * 60 * 1000;

export interface RunRecord {
  version: 1;
  run: string;
  thread: string;
  driver: 'claude';
  program: string;
  args: string[];
  cwd: string;
  pid: number | null;
  startedAt: number;
  state: 'live' | 'ended' | 'lost';
  endedAt: number | null;
  /** The last event Mozel says its thread file holds. */
  acked: number;
}

interface RunHost {
  /** Each journal line as it is numbered; sent to the Mozel that follows the run. */
  line: (run: Run, line: JournalLine) => void;
  catalog: (run: Run, catalog: AgentCatalog) => void;
  /** The run's state changed (a turn began or ended, a request came or went, the program ended). */
  changed: (run: Run) => void;
  /** An event the user should hear of while Mozel is closed. */
  event: (run: Run, event: AgentEvent) => void;
  log: (kind: string, fields?: Record<string, string | number | boolean | null>) => void;
  now: () => number;
}

export class Run {
  readonly record: RunRecord;
  readonly journal: Journal;
  private session: DriverSession | null = null;
  private readonly withholder = new Withholder();
  /** The door's address and token the program was started with: in memory only. */
  door: { url: string; token: string } | null = null;
  title = '';
  agent = '';
  catalog: AgentCatalog | null = null;
  /** A turn is at work (from a message that began one to its end). */
  busy = false;
  /** Requests its program waits on. */
  readonly asking = new Set<string>();
  /** Mozel follows it: events go to Mozel as they come. */
  followed = false;

  readonly dir: string;
  private readonly host: RunHost;

  constructor(dir: string, record: RunRecord, host: RunHost) {
    this.dir = dir;
    this.host = host;
    this.record = record;
    this.journal = new Journal(path.join(dir, 'events.jsonl'), { now: host.now });
    this.journal.onLine = (line) => this.host.line(this, line);
    this.journal.onFull = (full) => this.host.log(full ? 'journal-full' : 'journal-waits', { run: record.run });
  }

  get id(): string {
    return this.record.run;
  }

  get live(): boolean {
    return this.record.state === 'live';
  }

  info(): RunInfo {
    return { run: this.id, thread: this.record.thread, driver: 'claude', pid: this.record.pid, startedAt: this.record.startedAt, state: this.record.state, n: this.journal.last, busy: this.busy, door: this.door, can: this.session?.can?.() ?? {} };
  }

  /** Starts the program. Throws when it cannot (the folder, the file). */
  start(message: Extract<ToKeeper, { t: 'run.start' }>): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.journal.open();
    this.door = message.launch.door;
    this.title = message.title;
    this.agent = message.agent;
    this.save();
    this.session = claudeDriver.start({
      program: message.program,
      args: message.args,
      cwd: message.cwd,
      env: message.env,
      launch: message.launch,
      now: this.host.now,
      emit: (event) => this.emit(event),
      catalog: (catalog) => {
        this.catalog = catalog;
        this.host.catalog(this, catalog);
      },
      exited: (said) => this.ended(said),
      // Ask for plan usage only when Mozel asks (`run.askUsage`): nothing is asked while Mozel is closed.
      usageByCaller: true,
    });
    this.record.pid = this.session.pid?.() ?? null;
    this.save();
    this.host.log('run-started', { run: this.id, pid: this.record.pid });
  }

  private emit(raw: AgentEvent): void {
    const event = this.withholder.filter(raw);
    if (event.type === 'turn-ended') {
      this.busy = false;
      this.asking.clear();
    } else if (event.type === 'request') this.asking.add(event.request.id);
    else if (event.type === 'request-gone') this.asking.delete(event.id);
    this.journal.append(event);
    this.host.event(this, event);
    if (event.type === 'turn-ended' || event.type === 'request' || event.type === 'request-gone') this.host.changed(this);
  }

  private ended(said: string | null): void {
    if (!this.live) return;
    this.session = null;
    this.journal.exit(said);
    this.record.state = 'ended';
    this.record.endedAt = this.host.now();
    this.record.pid = null;
    this.save();
    this.host.log('run-ended', { run: this.id, by: 'itself' });
    this.host.changed(this);
  }

  /** Ends the program (Mozel asked, the keeper is stopping, or it rested a day without Mozel) and journals its end. */
  stop(said: string | null): void {
    if (!this.live || !this.session) return;
    const session = this.session;
    this.session = null;
    session.stop();
    this.busy = false;
    this.asking.clear();
    this.journal.exit(said);
    this.record.state = 'ended';
    this.record.endedAt = this.host.now();
    this.save();
    this.host.log('run-ended', { run: this.id, by: 'asked' });
    this.host.changed(this);
  }

  /** Passes a request from Mozel to the run's program. Returns the reply's data. */
  async call(message: ToKeeper, agentsDir: string): Promise<unknown> {
    const session = this.session;
    if (!session) throw Object.assign(new Error('That run has ended'), { code: 'ended' });
    switch (message.t) {
      case 'run.send': {
        const images = await readImages(message.images, path.join(agentsDir, 'files', this.record.thread));
        if (!message.steer) {
          this.busy = true;
          this.host.changed(this);
        }
        session.send(message.id, message.text, images, message.steer);
        return {};
      }
      case 'run.interrupt':
        session.interrupt();
        return {};
      case 'run.answer':
        session.answer(message.answer);
        return { permissions: session.lastSentPermissions?.() ?? [] };
      case 'run.setAccess':
        return { ok: session.setAccess(message.access, message.plan) };
      case 'run.setModel':
        return { ok: session.setModel(message.model, message.effort) };
      case 'run.setMode':
        session.setMode?.(message.mode);
        return {};
      case 'run.setOption':
        return { ok: session.setOption?.(message.id, message.value) ?? false };
      case 'run.compact':
        session.compact?.(message.id);
        return {};
      case 'run.stopHelper':
        return { ok: session.stopHelper?.(message.callId) ?? false };
      case 'run.stopTask':
        return { ok: session.stopTask?.(message.taskId) ?? false };
      case 'run.taskOutput': {
        const tail: OutputTail | null = (await session.taskOutput?.(message.taskId)) ?? null;
        return { tail };
      }
      case 'run.forgetLeave':
        return { ok: session.forgetLeave?.(message.updates) ?? false };
      case 'run.askUsage':
        // False: the program refused the request earlier (an older Claude Code), and Mozel stops asking.
        return { ok: session.askUsageNow?.() ?? false };
      default:
        throw Object.assign(new Error('Not a call of a run'), { code: 'bad-message' });
    }
  }

  /** Mozel's thread file holds every event up to `n`. */
  ack(n: number): void {
    if (n <= this.record.acked) return;
    this.record.acked = Math.min(n, this.journal.last);
    this.save();
  }

  save(): void {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const file = path.join(this.dir, 'run.json');
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.record), { mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      this.host.log('run-not-saved', { run: this.id });
    }
  }
}

/** Reads the images a message names, only from the conversation's own folder, 5 MB each at most. */
async function readImages(images: ReadonlyArray<{ path: string; mediaType: string }>, folder: string): Promise<AgentImage[]> {
  const out: AgentImage[] = [];
  let root: string;
  try {
    root = realpathSync(folder);
  } catch {
    return out;
  }
  for (const image of images) {
    try {
      const real = realpathSync(image.path);
      if (path.dirname(real) !== root) continue;
      const info = statSync(real);
      if (!info.isFile() || info.size > IMAGE_MAX_BYTES) continue;
      out.push({ path: real, mediaType: image.mediaType, data: readFileSync(real).toString('base64') });
    } catch {
      /* a missing image is left out */
    }
  }
  return Promise.resolve(out);
}

function runRecordFrom(raw: unknown): RunRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const ok = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value);
  if (!ok(r['run'], /^[A-Za-z0-9-]{1,64}$/) || !ok(r['thread'], /^[A-Za-z0-9-]{1,64}$/) || r['driver'] !== 'claude' || typeof r['program'] !== 'string' || typeof r['cwd'] !== 'string') return null;
  const state = r['state'] === 'live' || r['state'] === 'ended' || r['state'] === 'lost' ? r['state'] : null;
  if (!state || typeof r['startedAt'] !== 'number') return null;
  return {
    version: 1,
    run: r['run'],
    thread: r['thread'],
    driver: 'claude',
    program: r['program'],
    args: Array.isArray(r['args']) ? r['args'].filter((arg): arg is string => typeof arg === 'string').slice(0, 256) : [],
    cwd: r['cwd'],
    pid: typeof r['pid'] === 'number' && Number.isInteger(r['pid']) && r['pid'] > 1 ? r['pid'] : null,
    startedAt: r['startedAt'],
    state,
    endedAt: typeof r['endedAt'] === 'number' ? r['endedAt'] : null,
    acked: typeof r['acked'] === 'number' && Number.isInteger(r['acked']) && r['acked'] >= 0 ? r['acked'] : 0,
  };
}

/** The runs a keeper finds in its folder when it starts. */
export function runsOnDisk(runsDir: string): Array<{ dir: string; record: RunRecord }> {
  let names: string[];
  try {
    names = readdirSync(runsDir);
  } catch {
    return [];
  }
  const out: Array<{ dir: string; record: RunRecord }> = [];
  for (const name of names) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) continue;
    const dir = path.join(runsDir, name);
    try {
      const record = runRecordFrom(JSON.parse(readFileSync(path.join(dir, 'run.json'), 'utf8')));
      if (record && record.run === name) out.push({ dir, record });
    } catch {
      /* not a run */
    }
  }
  return out;
}

/** What the system reports of a process (the same `ps` the writer locks use). */
function processFacts(pid: number): Promise<ReturnType<typeof parseProcessLine>> {
  return new Promise((resolve) => {
    execFile('ps', ['-ww', '-o', 'pid=,pgid=,stat=,etime=,args=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 }, (error, stdout) => {
      if (error && !stdout) return resolve(null);
      const line = stdout.split('\n').find((one) => one.trim() !== '');
      resolve(line ? parseProcessLine(line, Date.now()) : null);
    });
  });
}

/**
 * Settles a run an earlier keeper held (it was killed, or the Mac restarted). What is left of its program is ended by
 * the writer locks' rule (same group, a command line that runs that program, a start within 5 s of the recorded one),
 * its journal gets the end line, and it is listed as lost. Returns the words of its end.
 */
export async function settleLost(dir: string, record: RunRecord, now: number): Promise<string> {
  const booted = now - os.uptime() * 1000;
  const said = record.startedAt < booted ? 'The Mac restarted: the agent’s program did not survive it' : 'Mozel’s keeper stopped: the agent’s program went with it';
  if (record.pid !== null) {
    const lock: WriterLock = { version: 1, threadId: record.thread, pid: record.pid, pgid: record.pid, program: record.program, args: record.args.slice(0, 4), startedAt: record.startedAt, owner: 0 };
    const facts = await processFacts(record.pid);
    if (facts && isLockedProgram(facts, lock)) {
      try {
        process.kill(-record.pid, 'SIGTERM');
      } catch {
        /* gone */
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      try {
        process.kill(-record.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
  const journal = new Journal(path.join(dir, 'events.jsonl'), { now: () => now });
  // An end line already exists (the keeper ended it, then exited): leave it.
  const { lines } = readJournal(path.join(dir, 'events.jsonl'));
  if (!lines.some((line) => line.x)) {
    journal.open();
    journal.exit(said);
  }
  record.state = 'lost';
  record.endedAt ??= now;
  record.pid = null;
  writeFileSync(path.join(dir, 'run.json'), JSON.stringify(record), { mode: 0o600 });
  return said;
}

/** Removes a run's folder a day after it ended, once Mozel acknowledged its last event. */
export function sweepRun(dir: string, record: RunRecord, last: number, now: number): boolean {
  if (record.state === 'live' || record.endedAt === null || now - record.endedAt < RUN_KEPT_MS || record.acked < last) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}
