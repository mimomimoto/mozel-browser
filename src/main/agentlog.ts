// AgentLog: follows a Claude Code hook log (one JSON line per hook event, written by a hook of the
// user's own into `events.jsonl` in the folder `MOZEL_AGENT_LOG_DIR` names) and turns it into per-folder
// agent states. Off unless that variable is set: there is no default folder. The log never holds
// prompt text or tool output; Mozel reads only event names, tool names, a redacted one-line
// detail and the project's last two path segments. Nothing is written back.

import { EventEmitter } from 'node:events';
import { existsSync, statSync, createReadStream, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import type { AgentState } from '../shared/ipc.ts';

export interface HookEvent {
  ts: number;
  event: string;
  session: string;
  /** Last two path segments of the session's cwd, e.g. "apps/mozel". */
  project: string;
  tool: string;
  detail: string;
}

/** The log to follow: `events.jsonl` in `MOZEL_AGENT_LOG_DIR`, or none when the variable is not set. */
export function defaultLogFile(): string | null {
  const dir = process.env['MOZEL_AGENT_LOG_DIR'];
  return dir ? path.join(dir, 'events.jsonl') : null;
}

/** The last two path segments, the way the hook logger keys projects. */
export function projectKey(cwd: string): string {
  return cwd.split('/').filter(Boolean).slice(-2).join('/');
}

/** Maps a hook event to the state it implies (null = no change). */
export function stateFor(event: HookEvent): AgentState | null {
  switch (event.event) {
    case 'UserPromptSubmit':
    case 'PostToolUse':
      return { phase: 'thinking', tool: null, detail: null, at: event.ts };
    case 'PreToolUse':
      return { phase: 'tool', tool: event.tool || null, detail: event.detail || null, at: event.ts };
    case 'Stop':
      return { phase: 'waiting', tool: null, detail: null, at: event.ts };
    case 'Notification':
      return { phase: 'waiting', tool: null, detail: event.detail || null, at: event.ts };
    case 'SessionStart':
      return { phase: 'waiting', tool: null, detail: 'Session started', at: event.ts };
    case 'SessionEnd':
      return { phase: 'done', tool: null, detail: null, at: event.ts };
    default:
      return null;
  }
}

export function parseLine(line: string): HookEvent | null {
  try {
    const raw: unknown = JSON.parse(line);
    if (typeof raw !== 'object' || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r['event'] !== 'string' || typeof r['project'] !== 'string') return null;
    const ts = typeof r['ts'] === 'string' ? Date.parse(r['ts']) : NaN;
    return {
      ts: Number.isFinite(ts) ? ts : Date.now(),
      event: r['event'],
      session: typeof r['session'] === 'string' ? r['session'] : '',
      project: r['project'],
      tool: typeof r['tool'] === 'string' ? r['tool'] : '',
      detail: typeof r['detail'] === 'string' ? r['detail'].slice(0, 100) : '',
    };
  } catch {
    return null;
  }
}

/** A line longer than this is not one of the log's: it is skipped, not waited for. */
const MAX_LINE_BYTES = 1_000_000;

/**
 * The whole lines at the start of `bytes`, and how many bytes they take with their line
 * breaks. What follows the last line break is a line that is not finished yet.
 */
export function completeLines(bytes: Buffer): { lines: string[]; consumed: number } {
  const end = bytes.lastIndexOf(0x0a);
  if (end === -1) return bytes.byteLength > MAX_LINE_BYTES ? { lines: [], consumed: bytes.byteLength } : { lines: [], consumed: 0 };
  return { lines: bytes.subarray(0, end).toString('utf8').split('\n'), consumed: end + 1 };
}

/** Emits 'event' (HookEvent) for every new line appended to the log while running. */
export class AgentLog extends EventEmitter {
  private offset = 0;
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private reading = false;
  private readonly file: string | null;

  constructor(file: string | null = defaultLogFile()) {
    super();
    this.file = file;
  }

  start(): void {
    if (this.file === null) return; // No log named: nothing to follow.
    // Only lines appended from now on matter: start at the end of the file.
    try {
      this.offset = existsSync(this.file) ? statSync(this.file).size : 0;
    } catch {
      this.offset = 0;
    }
    const dir = path.dirname(this.file);
    try {
      if (existsSync(dir)) this.watcher = watch(dir, () => this.poll());
    } catch {
      this.watcher = null;
    }
    // fs.watch misses events on some volumes; a slow poll is the safety net.
    this.timer = setInterval(() => this.poll(), 2_000);
    this.timer.unref();
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private poll(): void {
    if (this.reading || this.file === null) return;
    const file = this.file;
    let size: number;
    try {
      if (!existsSync(file)) return;
      size = statSync(file).size;
    } catch {
      return;
    }
    if (size < this.offset) this.offset = 0; // rotated
    if (size === this.offset) return;
    this.reading = true;
    const start = this.offset;
    const chunks: Buffer[] = [];
    createReadStream(file, { start, end: size - 1 })
      .on('data', (chunk: string | Buffer) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      })
      .on('end', () => {
        this.reading = false;
        const { lines, consumed } = completeLines(Buffer.concat(chunks));
        // A line still being written stays for the next look: read in two halves, neither would parse.
        this.offset = start + consumed;
        for (const line of lines) {
          const event = parseLine(line.trim());
          if (event) this.emit('event', event);
        }
      })
      .on('error', () => {
        this.reading = false;
      });
  }
}
