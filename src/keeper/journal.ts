// The journal of a run: every event the run's driver emits, one numbered line each (from 1), in
// `runs/<run>/events.jsonl`. Mozel's thread file records the number of the last event it holds, and the rest is
// replayed from here after a crash, quit or update.
//
// - Each line is written with one `write`, which survives the end of any process.
// - A sync costs about 5 ms, so only a turn's end, a request, a command's start and the program's end are synced at
//   once; other lines are synced at most once a second. A power cut loses at most the last second of streamed words.
// - Consecutive text, thinking and tool output of one entry within 50 ms are merged into one line.
// - A line that cannot be written (a full disk) is held in memory, at most 32 MB a run, and retried every 10 s.
// - Output of commands that print secrets is withheld before it is written (`Withholder`).

import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import { agentEvent } from '../shared/keeper-wire.ts';
import { withholds, type AgentEvent, type ToolEntry } from '../shared/agent.ts';
import { SECRET_OUTPUT_WITHHELD as WITHHELD } from '../shared/secret-commands.ts';

const JOURNAL_VERSION = 1;
/** Streamed words of one entry that come within this time are one line. */
export const MERGE_MS = 50;
/** Lines that are not synced yet are synced within this time. */
const SYNC_MS = 1_000;
/** What a run may hold in memory while its lines cannot be written. */
const HELD_MAX_BYTES = 32 * 1024 * 1024;
const RETRY_MS = 10_000;

export interface JournalLine {
  v: number;
  n: number;
  at: number;
  /** An event; absent on the line that says the program ended. */
  e?: AgentEvent;
  /** The program ended: the end of its error output (null when it was asked to end, or said nothing). */
  x?: { said: string | null };
}

interface JournalDeps {
  now?: () => number;
  /** How a line is written (tests replace it to simulate a full disk). */
  write?: (fd: number, text: string) => void;
  sync?: (fd: number) => void;
  setTimer?: (fn: () => void, ms: number) => { cancel: () => void };
}

type Growing = Extract<AgentEvent, { type: 'text' | 'thinking' | 'tool-output' }>;
const grows = (event: AgentEvent): event is Growing => ((event.type === 'text' || event.type === 'thinking') && event.append && !event.done) || event.type === 'tool-output';
/** The moments a line is synced at once: a turn's end, a request, a command's start. */
const syncsAtOnce = (event: AgentEvent): boolean => event.type === 'turn-ended' || event.type === 'turn-started' || event.type === 'request' || (event.type === 'tool' && event.tool === 'command');

const defaultTimer = (fn: () => void, ms: number): { cancel: () => void } => {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return { cancel: () => clearTimeout(timer) };
};

export class Journal {
  private fd: number | null = null;
  private n: number;
  private held: Growing | null = null;
  private heldAt = 0;
  private mergeTimer: { cancel: () => void } | null = null;
  private syncTimer: { cancel: () => void } | null = null;
  private retryTimer: { cancel: () => void } | null = null;
  private unsynced = false;
  /** Lines that could not be written yet (a full disk), in order. */
  private pending: string[] = [];
  private pendingBytes = 0;
  private ended = false;
  private readonly now: () => number;
  private readonly write: (fd: number, text: string) => void;
  private readonly sync: (fd: number) => void;
  private readonly timer: (fn: () => void, ms: number) => { cancel: () => void };
  /** Each line as it is numbered (what followers are sent). */
  onLine: (line: JournalLine) => void = () => undefined;
  /** Called when the held lines pass the per-run memory limit. */
  onFull: (full: boolean) => void = () => undefined;

  private readonly file: string;

  constructor(file: string, deps: JournalDeps = {}) {
    this.file = file;
    this.now = deps.now ?? Date.now;
    this.write = deps.write ?? ((fd, text) => void writeSync(fd, text));
    this.sync = deps.sync ?? fsyncSync;
    this.timer = deps.setTimer ?? defaultTimer;
    // An existing journal (from an earlier keeper) continues numbering from its last whole line.
    this.n = existsSync(file) ? readJournal(file).last : 0;
  }

  /** The number of the last line (written, held, or about to be). */
  get last(): number {
    return this.n + (this.held ? 1 : 0);
  }

  /** Lines that wait for the disk. */
  get waiting(): number {
    return this.pending.length;
  }

  open(): void {
    if (this.fd === null) this.fd = openSync(this.file, 'a', 0o600);
  }

  append(event: AgentEvent): void {
    if (this.ended) return;
    const at = this.now();
    if (grows(event)) {
      const held = this.held;
      if (held && held.type === event.type && held.id === event.id && at - this.heldAt <= MERGE_MS) {
        held.text += event.text;
        return;
      }
      this.release();
      this.held = { ...event };
      this.heldAt = at;
      this.mergeTimer = this.timer(() => this.release(), MERGE_MS);
      return;
    }
    this.release();
    this.line({ v: JOURNAL_VERSION, n: this.n + 1, at, e: event }, syncsAtOnce(event));
  }

  /** The program ended: writes the last line, syncs, closes the file and returns the line's number. */
  exit(said: string | null): number {
    if (this.ended) return this.n;
    this.release();
    const n = this.n + 1;
    this.line({ v: JOURNAL_VERSION, n, at: this.now(), x: { said } }, true);
    this.ended = true;
    this.close();
    return n;
  }

  /** Writes what is held and syncs it (the keeper is about to go). */
  flush(): void {
    this.release();
    this.trySync();
  }

  close(): void {
    this.mergeTimer?.cancel();
    this.syncTimer?.cancel();
    this.release();
    this.tryWrite();
    this.trySync();
    if (this.fd !== null && this.pending.length === 0) {
      try {
        closeSync(this.fd);
      } catch {
        /* closed already */
      }
      this.fd = null;
      this.retryTimer?.cancel();
    }
  }

  /** Streamed words that were being put together go out as a line. */
  private release(): void {
    this.mergeTimer?.cancel();
    this.mergeTimer = null;
    const held = this.held;
    if (!held) return;
    this.held = null;
    this.line({ v: JOURNAL_VERSION, n: this.n + 1, at: this.heldAt, e: held }, false);
  }

  private line(line: JournalLine, syncNow: boolean): void {
    this.n = line.n;
    const text = `${JSON.stringify(line)}\n`;
    this.pending.push(text);
    this.pendingBytes += Buffer.byteLength(text);
    this.tryWrite();
    if (syncNow) this.trySync();
    else if (!this.syncTimer && this.unsynced)
      this.syncTimer = this.timer(() => {
        this.syncTimer = null;
        this.trySync();
      }, SYNC_MS);
    this.onLine(line);
  }

  private tryWrite(): void {
    if (this.fd === null) this.open();
    while (this.pending.length > 0) {
      const text = this.pending[0]!;
      try {
        this.write(this.fd!, text);
      } catch {
        // The disk is full or the file is gone: hold the line and retry.
        this.onFull(this.pendingBytes > HELD_MAX_BYTES);
        this.retryTimer ??= this.timer(() => {
          this.retryTimer = null;
          this.tryWrite();
          if (this.ended) this.close();
        }, RETRY_MS);
        return;
      }
      this.pending.shift();
      this.pendingBytes -= Buffer.byteLength(text);
      this.unsynced = true;
    }
  }

  private trySync(): void {
    this.syncTimer?.cancel();
    this.syncTimer = null;
    if (this.fd === null || !this.unsynced) return;
    try {
      this.sync(this.fd);
      this.unsynced = false;
    } catch {
      /* tried again with the next line */
    }
  }
}

/**
 * Reads a journal back: its whole lines after `after`, in order. A last line without a line break is a cut-off write
 * and is dropped; a line that is not a journal line is skipped and counted in `damaged`.
 */
export function readJournal(file: string, after = 0): { lines: JournalLine[]; damaged: number; last: number } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { lines: [], damaged: 0, last: 0 };
  }
  const parts = text.split('\n');
  // What follows the last line break was being written when the writer stopped.
  parts.pop();
  const lines: JournalLine[] = [];
  let damaged = 0;
  let last = 0;
  for (const part of parts) {
    if (part === '') continue;
    const line = lineFrom(part);
    if (!line || line.n <= last) {
      damaged += 1;
      continue;
    }
    last = line.n;
    if (line.n > after) lines.push(line);
  }
  return { lines, damaged, last };
}

function lineFrom(text: string): JournalLine | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r['v'] !== JOURNAL_VERSION || typeof r['n'] !== 'number' || !Number.isInteger(r['n']) || r['n'] < 1 || typeof r['at'] !== 'number') return null;
  if (r['x'] !== undefined) {
    const x = r['x'] as Record<string, unknown> | null;
    if (!x || typeof x !== 'object' || !(x['said'] === null || typeof x['said'] === 'string')) return null;
    return { v: JOURNAL_VERSION, n: r['n'], at: r['at'], x: { said: x['said'] === null ? null : String(x['said']).slice(0, 8000) } };
  }
  const event = agentEvent(r['e']);
  return event ? { v: JOURNAL_VERSION, n: r['n'], at: r['at'], e: event } : null;
}

/**
 * Withholds the output of commands that print secrets (shared/secret-commands.ts), as the engine does
 * (`withheldEvent`). The run's `tool` events say which calls are such commands.
 */
export class Withholder {
  private readonly secret = new Set<string>();

  filter(event: AgentEvent): AgentEvent {
    if (event.type === 'tool') {
      if (withholds({ kind: 'tool', tool: event.tool, title: event.title, detail: event.detail } as ToolEntry)) this.secret.add(event.id);
      return event;
    }
    if (event.type === 'tool-output' && this.secret.has(event.id)) return { ...event, text: '' };
    if (event.type === 'tool-done' && this.secret.has(event.id)) {
      this.secret.delete(event.id);
      return { ...event, output: event.output === null ? null : WITHHELD };
    }
    return event;
  }
}

