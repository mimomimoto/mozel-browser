// One writer per conversation.
//
// While a conversation's program runs, a file in the profile (`agents/locks/<conversation>.json`) names it: its
// pid, which leads its own process group (line-process.ts starts it `detached`), the file it runs, and its start
// time. Before another program starts for the same conversation, a program the file names that still runs is
// stopped with its whole group: one left by a Mozel that crashed or was killed, or one still exiting after Mozel
// ended it. So two programs never write in one folder for one conversation.
//
// A process is stopped only while it is still that program: same process group, a command line that runs that
// file, and a start time within seconds of the recorded one. Pids are reused; any other process is left alone and
// only the file is removed.

import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface WriterLock {
  version: 1;
  threadId: string;
  /** The program's process. */
  pid: number;
  /** Its process group (the same id, since it leads its own group). */
  pgid: number;
  /** The file it was started from, and the preset's own arguments (the script a runtime such as node runs). */
  program: string;
  args: string[];
  /** Start time in wall-clock ms since the epoch, as `ps` reports processes. */
  startedAt: number;
  /** The pid of the Mozel main process that started it. */
  owner: number;
}

/** A process as `ps` reports it. */
export interface ProcessFacts {
  pid: number;
  pgid: number;
  /** Its command line as the system shows it. */
  args: string;
  /** Start time computed from the elapsed time (second precision). */
  startedAt: number;
  /** Exited and not yet reaped by its parent. */
  zombie: boolean;
}

/** Allowed difference between the start `ps` reports and the recorded one: `ps` gives whole seconds, rounded down. */
export const START_SLACK_MS = 5_000;
/** Wait after SIGTERM, then after SIGKILL. */
const TERM_WAIT_MS = 2_000;
const KILL_WAIT_MS = 1_000;
/** How long `release` waits for the process to exit before keeping the lock. */
const RELEASE_WAIT_MS = 8_000;
const POLL_MS = 50;
const ARGS_KEPT = 4;
const ARG_MAX = 1_000;

const ids = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 1 ? value : null);

/** Parses a lock file; null for anything that is not one. */
export function lockFromRecord(raw: unknown): WriterLock | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const pid = ids(r['pid']);
  const pgid = ids(r['pgid']) ?? pid;
  const threadId = typeof r['threadId'] === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(r['threadId']) ? r['threadId'] : null;
  const program = typeof r['program'] === 'string' && r['program'].trim() !== '' && r['program'].length <= 4096 ? r['program'] : null;
  const startedAt = typeof r['startedAt'] === 'number' && Number.isFinite(r['startedAt']) && r['startedAt'] > 0 ? r['startedAt'] : null;
  if (pid === null || pgid === null || threadId === null || program === null || startedAt === null) return null;
  const args = Array.isArray(r['args']) ? r['args'].filter((arg): arg is string => typeof arg === 'string' && arg.length <= ARG_MAX).slice(0, ARGS_KEPT) : [];
  const owner = typeof r['owner'] === 'number' && Number.isInteger(r['owner']) && r['owner'] > 0 ? r['owner'] : 0;
  return { version: 1, threadId, pid, pgid, program, args, startedAt, owner };
}

/** `ps`'s elapsed time (`[[dd-]hh:]mm:ss`) in milliseconds; null for anything else. */
export function elapsedMs(etime: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

/** One line of `ps -o pid=,pgid=,stat=,etime=,args=`, read at `now`; null when it is not one. */
export function parseProcessLine(line: string, now: number): ProcessFacts | null {
  const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
  if (!match) return null;
  const elapsed = elapsedMs(match[4]!);
  if (elapsed === null) return null;
  return { pid: Number(match[1]), pgid: Number(match[2]), zombie: match[3]!.startsWith('Z'), startedAt: now - elapsed, args: match[5]!.trim() };
}

/**
 * Whether a command line runs the program a lock names: the file itself appears in it (a runtime's script, or the
 * program as started), or one of its first words is a file of the same name (a program that renamed itself), and
 * the preset's first argument appears too.
 */
export function runsProgram(args: string, lock: Pick<WriterLock, 'program' | 'args'>): boolean {
  const base = (file: string): string => file.split('/').pop() ?? file;
  const head = args.trim().split(/\s+/).slice(0, 3);
  const program = args.includes(lock.program) || head.some((word) => base(word) === base(lock.program));
  const first = lock.args.find((arg) => arg.trim() !== '');
  return program && (first === undefined || args.includes(first));
}

/** Whether a process is still the program a lock names, not another process that got its pid since. */
export function isLockedProgram(facts: ProcessFacts, lock: WriterLock): boolean {
  return facts.pid === lock.pid && facts.pgid === lock.pgid && !facts.zombie && Math.abs(facts.startedAt - lock.startedAt) <= START_SLACK_MS && runsProgram(facts.args, lock);
}

/** The result of `clear`. `stopped`: a named program still ran and was ended. `ownRun`: this Mozel process wrote the lock. */
type Cleared = { found: false } | { found: true; stopped: boolean; ownRun: boolean; lock: WriterLock };

interface WriterLockDeps {
  /** `ps` facts of a process; null when there is none. */
  facts?: (pid: number) => Promise<ProcessFacts | null>;
  /** Sends a signal to a process group (0 checks that it exists); false when there is none. */
  signal?: (pgid: number, signal: NodeJS.Signals | 0) => boolean;
  /** Whether a process exists. */
  alive?: (pid: number) => boolean;
  sleep?: (ms: number) => Promise<void>;
  /** The wall clock, which `ps` times are on. */
  now?: () => number;
}

function psFacts(pid: number): Promise<ProcessFacts | null> {
  return new Promise((resolve) => {
    execFile('ps', ['-ww', '-o', 'pid=,pgid=,stat=,etime=,args=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 }, (error, stdout) => {
      if (error && !stdout) return resolve(null);
      const line = stdout.split('\n').find((one) => one.trim() !== '');
      resolve(line ? parseProcessLine(line, Date.now()) : null);
    });
  });
}

function signalGroup(pgid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    // EPERM: the process exists (what signal 0 asks) but is not Mozel's to end.
    return signal === 0 && (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class WriterLocks {
  private readonly dir: string;
  private readonly facts: (pid: number) => Promise<ProcessFacts | null>;
  private readonly signal: (pgid: number, signal: NodeJS.Signals | 0) => boolean;
  private readonly alive: (pid: number) => boolean;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** Process groups are Unix only: on Windows nothing is written or stopped. */
  private readonly off = process.platform === 'win32';

  constructor(dir: string, deps: WriterLockDeps = {}) {
    this.dir = dir;
    this.facts = deps.facts ?? psFacts;
    this.signal = deps.signal ?? signalGroup;
    this.alive = deps.alive ?? processAlive;
    // The timer is unref'd so a quit does not wait for it.
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()));
    this.now = deps.now ?? Date.now;
  }

  private file(threadId: string): string {
    return path.join(this.dir, `${threadId}.json`);
  }

  /** A conversation's lock as on disk; null when there is none or it cannot be read. */
  read(threadId: string): WriterLock | null {
    try {
      return lockFromRecord(JSON.parse(readFileSync(this.file(threadId), 'utf8')));
    } catch {
      return null;
    }
  }

  /** Records a program just started for a conversation, atomically (temporary file, then rename), so a crash right after finds it. */
  take(threadId: string, program: { pid: number; program: string; args: readonly string[] }): void {
    if (this.off || !/^[A-Za-z0-9-]{1,64}$/.test(threadId)) return;
    const lock: WriterLock = { version: 1, threadId, pid: program.pid, pgid: program.pid, program: program.program, args: program.args.slice(0, ARGS_KEPT).map((arg) => arg.slice(0, ARG_MAX)), startedAt: this.now(), owner: process.pid };
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file(threadId)}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(lock), { mode: 0o600 });
      renameSync(tmp, this.file(threadId));
    } catch (error) {
      console.warn('[agent] the lock of a conversation could not be written:', error instanceof Error ? error.message : error);
    }
  }

  /** Removes a conversation's lock if it still names this pid; a newer program may have taken it meanwhile. */
  private drop(threadId: string, pid: number): void {
    if (this.read(threadId)?.pid !== pid) return;
    try {
      unlinkSync(this.file(threadId));
    } catch {
      /* gone already */
    }
  }

  /**
   * A conversation's program ended or was asked to: remove its lock once the process is gone. If it is still there
   * after a while the lock stays, and the next start checks again.
   */
  async release(threadId: string, pid: number): Promise<void> {
    if (this.off) return;
    const until = this.now() + RELEASE_WAIT_MS;
    while (this.alive(pid) && this.now() < until) await this.sleep(POLL_MS * 2);
    if (!this.alive(pid)) this.drop(threadId, pid);
  }

  /**
   * Before a program starts for a conversation: a program its lock names that still runs is ended with its whole
   * process group, unless it is `keep` (the program that runs for it now). The lock is removed either way.
   */
  async clear(threadId: string, keep: number | null): Promise<Cleared> {
    if (this.off) return { found: false };
    const lock = this.read(threadId);
    if (!lock || lock.pid === keep) return { found: false };
    const facts = await this.facts(lock.pid);
    const stopped = facts !== null && isLockedProgram(facts, lock) ? await this.stop(lock) : false;
    this.drop(threadId, lock.pid);
    return { found: true, stopped, ownRun: lock.owner === process.pid, lock };
  }

  /** Ends a lock's program and its group: SIGTERM, then SIGKILL. True when it existed. */
  private async stop(lock: WriterLock): Promise<boolean> {
    if (!this.signal(lock.pgid, 'SIGTERM')) return false;
    if (await this.gone(lock.pgid, TERM_WAIT_MS)) return true;
    // Still there. A process group id is not reused while any member lives, so the signal reaches the same group.
    this.signal(lock.pgid, 'SIGKILL');
    await this.gone(lock.pgid, KILL_WAIT_MS);
    return true;
  }

  private async gone(pgid: number, ms: number): Promise<boolean> {
    const until = this.now() + ms;
    for (;;) {
      if (!this.signal(pgid, 0)) return true;
      if (this.now() >= until) return false;
      await this.sleep(POLL_MS);
    }
  }
}
