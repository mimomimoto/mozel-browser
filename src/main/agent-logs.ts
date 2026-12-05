// The tokens of the agents' own session logs on this Mac (the reading is in shared/agent-logs.ts):
// Claude Code's `<home>/.claude/projects/**/*.jsonl`, Codex's `<home>/.codex/sessions/**/*.jsonl`, Gemini CLI's
// `<home>/.gemini/tmp/<project>/chats/**/*.jsonl` (and older `*.json`), Qwen Code's `<home>/.qwen/projects/*/chats/*.jsonl`,
// GitHub Copilot CLI's `<home>/.copilot/session-state/<session>/events.jsonl`,
// and OpenCode's database `<home>/.local/share/opencode/opencode*.db` (asked for a few figures of its messages, read-only).
// Read as they grow: each file's place (its size, its inode, how far it was read, what Codex's reader carries; for a
// database, the last change it was read to) is kept in `<userData>/agent-logs.json` with the counts by hour, provider,
// model and folder, the folders each program worked in (with how many of its sessions, as hashes), and the hashes of the
// requests counted (a request copied into a second file is not counted again). A read takes at most `budget` bytes,
// newest files first, and gives the main process back between pieces; what is left is read by the next one. Files
// untouched for 31 days are not read. A format a program changed, or a file that cannot be read, counts nothing and says
// nothing. Only usage figures, models, times and folders leave a line; nothing else is kept or logged.

import { createHash } from 'node:crypto';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addToBuckets,
  CLAUDE_MARK,
  claudeUsageOf,
  codexUsageOf,
  COPILOT_MARKS,
  copilotUsageOf,
  emptyCodexCarry,
  emptyCopilotCarry,
  GEMINI_MARK,
  geminiFileUsage,
  geminiUsageOf,
  hourOf,
  LOG_KEEP_MS,
  openCodeUsageOf,
  QWEN_MARK,
  qwenUsageOf,
  type CodexCarry,
  type CopilotCarry,
  type LogBucket,
  type LogUsage,
} from '../shared/agent-logs.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

interface FileState {
  size: number;
  ino: number;
  offset: number;
  carry?: CodexCarry;
  /** What Copilot CLI's reader carries through a session's events. */
  copilot?: CopilotCarry;
  /** A Gemini CLI session's project folder (where its file lies says it). */
  cwd?: string;
  /** A database's: what says whether it changed (its and its log's sizes and times). */
  sig?: string;
}

export interface AgentLogsDeps {
  /** The home folder the programs keep their logs under (`os.homedir()`; a test's own); null: no logs are read. */
  home: () => string | null;
  /** Where the places and counts are kept. */
  file: string;
  now?: () => number;
  /** How many bytes one read takes at most (256 MB). */
  budget?: number;
}

/** What a read found: which programs keep logs here, how much was read, and whether older logs are still unread. */
export interface LogsRead {
  providers: string[];
  bytes: number;
  behind: boolean;
}

/** A folder a program worked in, from its logs: when last, in how many of its sessions. */
export interface LogFolder {
  provider: string;
  cwd: string;
  at: number;
  sessions: number;
}

/** How a program's log files are read: line by line (what must be in a line to parse it), or a whole JSON file. */
type Kind = 'claude' | 'codex' | 'gemini' | 'qwen' | 'copilot';

const CHUNK = 4 * 1024 * 1024;
const LINE_MAX = 64 * 1024 * 1024;
/** An older Gemini CLI session (one JSON file) is read whole up to this size, else passed over. */
const WHOLE_MAX = 64 * 1024 * 1024;
/** The sessions a folder keeps count of (as hashes), at most. */
const SESSIONS_MAX = 200;
const NEWLINE = 10;
const CODEX_MARKS = ['"token_count"', '"token_usage_record"', '"turn_context"', '"session_meta"'].map((one) => Buffer.from(one));
const COPILOT_MARK_BYTES = COPILOT_MARKS.map((one) => Buffer.from(one));
const CLAUDE_MARK_BYTES = Buffer.from(CLAUDE_MARK);
const GEMINI_MARK_BYTES = Buffer.from(GEMINI_MARK);
const QWEN_MARK_BYTES = Buffer.from(QWEN_MARK);
const PROVIDER = /^[a-z][a-z0-9-]{0,39}$/;
const hashOf = (key: string): string => createHash('sha256').update(key).digest('base64url').slice(0, 16);
const yieldToMain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A Gemini CLI or Qwen Code session file: under a `chats` folder, not a backup or a half-written copy. */
const geminiFile = (name: string): boolean => /(^|[\\/])chats[\\/].+\.jsonl?$/.test(name) && !/\.(unreadable|tmp)-/.test(name);
const qwenFile = (name: string): boolean => /(^|[\\/])chats[\\/][^\\/]+\.jsonl$/.test(name);
const copilotFile = (name: string): boolean => /^[^\\/]+[\\/]events\.jsonl$/.test(name);

/**
 * OpenCode's figures of its answers, asked of the database itself: only these columns ever reach Mozel (the message's
 * words stay in it). 2.x keeps `session_message` and `session_v2`; 1.x `message` and `session`. A message counts once it
 * has ended (`time.completed`); one read again later is not counted again (its key). `?1`: the last change read, less ten
 * minutes; `?2`: the oldest moment kept.
 */
const OPENCODE_QUERIES: ReadonlyArray<{ tables: readonly [string, string]; sql: string }> = [
  {
    tables: ['session_message', 'session_v2'],
    sql: `SELECT m.id AS id, m.session_id AS session, m.time_created AS at, m.time_updated AS updated,
      json_extract(m.data, '$.model.id') AS model, json_extract(m.data, '$.tokens.total') AS total,
      json_extract(m.data, '$.tokens.input') AS input, json_extract(m.data, '$.tokens.output') AS output,
      json_extract(m.data, '$.tokens.reasoning') AS reasoning, json_extract(m.data, '$.tokens.cache.read') AS cache_read,
      json_extract(m.data, '$.tokens.cache.write') AS cache_write, s.directory AS cwd
      FROM session_message m LEFT JOIN session_v2 s ON s.id = m.session_id
      WHERE m.type = 'assistant' AND m.time_updated > ?1 AND m.time_created >= ?2 AND json_extract(m.data, '$.time.completed') IS NOT NULL`,
  },
  {
    tables: ['message', 'session'],
    sql: `SELECT m.id AS id, m.session_id AS session, m.time_created AS at, m.time_updated AS updated,
      json_extract(m.data, '$.modelID') AS model, json_extract(m.data, '$.tokens.total') AS total,
      json_extract(m.data, '$.tokens.input') AS input, json_extract(m.data, '$.tokens.output') AS output,
      json_extract(m.data, '$.tokens.reasoning') AS reasoning, json_extract(m.data, '$.tokens.cache.read') AS cache_read,
      json_extract(m.data, '$.tokens.cache.write') AS cache_write, coalesce(json_extract(m.data, '$.path.cwd'), s.directory) AS cwd
      FROM message m LEFT JOIN session s ON s.id = m.session_id
      WHERE json_extract(m.data, '$.role') = 'assistant' AND m.time_updated > ?1 AND m.time_created >= ?2 AND json_extract(m.data, '$.time.completed') IS NOT NULL`,
  },
];
const OVERLAP_MS = 10 * 60 * 1000;
const numberOf = (value: unknown): number => (typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : NaN);

export class AgentLogs {
  private files = new Map<string, FileState>();
  private buckets = new Map<string, LogBucket>();
  /** The requests counted, by a hash of their key, with the hour each was in (dropped with its bucket). */
  private keys = new Map<string, number>();
  /** The folders each program worked in: when last, and its sessions there (hashes of their files or ids). */
  private places = new Map<string, { provider: string; cwd: string; at: number; sessions: string[] }>();
  private readonly loaded: Promise<void>;
  private reading: Promise<LogsRead> | null = null;
  private saving: ReturnType<typeof setTimeout> | null = null;
  private readonly deps: AgentLogsDeps;
  private readonly now: () => number;

  constructor(deps: AgentLogsDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.loaded = readJsonFile(deps.file).then((raw) => this.restore(raw));
  }

  private restore(raw: unknown): void {
    const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    if (data['version'] !== 1) return;
    const files = data['files'] && typeof data['files'] === 'object' ? (data['files'] as Record<string, Record<string, unknown>>) : {};
    for (const [file, one] of Object.entries(files)) {
      if (typeof one['size'] !== 'number' || typeof one['ino'] !== 'number' || typeof one['offset'] !== 'number') continue;
      const carry = one['carry'] && typeof one['carry'] === 'object' ? { ...emptyCodexCarry(), ...(one['carry'] as Partial<CodexCarry>) } : undefined;
      this.files.set(file, { size: one['size'], ino: one['ino'], offset: one['offset'], ...(carry ? { carry } : {}), ...(typeof one['cwd'] === 'string' ? { cwd: one['cwd'] } : {}), ...(typeof one['sig'] === 'string' ? { sig: one['sig'] } : {}), ...(one['copilot'] && typeof one['copilot'] === 'object' ? { copilot: { ...emptyCopilotCarry(), ...(one['copilot'] as Partial<CopilotCarry>) } } : {}) });
    }
    for (const one of Array.isArray(data['buckets']) ? (data['buckets'] as Array<Record<string, unknown>>) : []) {
      if (typeof one['hour'] !== 'number' || typeof one['tokens'] !== 'number') continue;
      const provider = typeof one['provider'] === 'string' && PROVIDER.test(one['provider']) ? one['provider'] : 'claude';
      addToBuckets(this.buckets, { key: null, at: one['hour'], tokens: one['tokens'], provider, model: typeof one['model'] === 'string' ? one['model'] : '', cwd: typeof one['cwd'] === 'string' ? one['cwd'] : '' });
    }
    const keys = data['keys'] && typeof data['keys'] === 'object' ? (data['keys'] as Record<string, unknown>) : {};
    for (const [hash, hour] of Object.entries(keys)) if (typeof hour === 'number') this.keys.set(hash, hour);
    for (const one of Array.isArray(data['places']) ? (data['places'] as Array<Record<string, unknown>>) : []) {
      if (typeof one['provider'] !== 'string' || !PROVIDER.test(one['provider']) || typeof one['cwd'] !== 'string' || typeof one['at'] !== 'number') continue;
      const sessions = Array.isArray(one['sessions']) ? one['sessions'].filter((s): s is string => typeof s === 'string').slice(-SESSIONS_MAX) : [];
      this.places.set(`${one['provider']}\u0000${one['cwd']}`, { provider: one['provider'], cwd: one['cwd'], at: one['at'], sessions });
    }
  }

  /** The programs' log folders under the home, each with what of it is a log. */
  private folders(): Array<{ provider: string; kind: Kind; dir: string; take: (name: string) => boolean }> {
    const home = this.deps.home();
    if (!home) return [];
    const jsonl = (name: string): boolean => name.endsWith('.jsonl');
    return [
      { provider: 'claude', kind: 'claude', dir: path.join(home, '.claude', 'projects'), take: jsonl },
      { provider: 'codex', kind: 'codex', dir: path.join(home, '.codex', 'sessions'), take: jsonl },
      { provider: 'gemini', kind: 'gemini', dir: path.join(home, '.gemini', 'tmp'), take: geminiFile },
      { provider: 'qwen', kind: 'qwen', dir: path.join(home, '.qwen', 'projects'), take: qwenFile },
      { provider: 'copilot', kind: 'copilot', dir: path.join(home, '.copilot', 'session-state'), take: copilotFile },
    ];
  }

  /** OpenCode's data folder under the home (XDG's data home, as OpenCode keeps it on every platform). */
  private openCodeDir(): string | null {
    const home = this.deps.home();
    return home ? path.join(home, '.local', 'share', 'opencode') : null;
  }

  /** Reads what the logs gained since the last read (one read at a time; a second call shares it). */
  read(): Promise<LogsRead> {
    this.reading ??= this.readOnce().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async readOnce(): Promise<LogsRead> {
    await this.loaded;
    const now = this.now();
    const providers: string[] = [];
    const found: Array<{ provider: string; kind: Kind; file: string; size: number; ino: number; mtime: number; cwd?: string }> = [];
    for (const { provider, kind, dir, take } of this.folders()) {
      const names = await readdir(dir, { recursive: true }).catch(() => null);
      if (names === null) continue;
      const logs = names.filter(take);
      if (logs.length === 0) continue;
      providers.push(provider);
      const roots = kind === 'gemini' ? await this.geminiRoots(dir) : null;
      for (const name of logs) {
        const file = path.join(dir, name);
        const st = await stat(file).catch(() => null);
        if (!st || !st.isFile() || st.mtimeMs < now - LOG_KEEP_MS) continue;
        found.push({ provider, kind, file, size: st.size, ino: st.ino, mtime: st.mtimeMs, ...(roots ? { cwd: roots(name) } : {}) });
      }
    }
    const databases = await this.openCodeFiles(now);
    if (databases.length > 0) providers.push('opencode');
    // A file no longer there, or too old to hold a counted hour, is forgotten (its counts stay with their hours).
    const live = new Set([...found.map((one) => one.file), ...databases.map((one) => one.file)]);
    for (const file of [...this.files.keys()]) if (!live.has(file)) this.files.delete(file);
    found.sort((a, b) => b.mtime - a.mtime);
    let budget = this.deps.budget ?? 256 * 1024 * 1024;
    let bytes = 0;
    let behind = false;
    for (const one of found) {
      let state = this.files.get(one.file);
      // A new file, one replaced (another inode) or one that shrank is read from its start: what it repeats is not
      // counted again (the requests' hashes). An older Gemini session (one JSON file) is read whole whenever it changed.
      const whole = one.kind === 'gemini' && one.file.endsWith('.json');
      if (!state || state.ino !== one.ino || one.size < state.offset || (whole && one.size !== state.size)) state = { size: one.size, ino: one.ino, offset: 0, ...(one.kind === 'codex' ? { carry: emptyCodexCarry() } : {}), ...(one.kind === 'copilot' ? { copilot: emptyCopilotCarry() } : {}) };
      state.size = one.size;
      if (one.cwd !== undefined) state.cwd = one.cwd;
      this.files.set(one.file, state);
      if (state.offset >= one.size) continue;
      if (budget <= 0) {
        behind = true;
        continue;
      }
      const took = whole ? await this.readWhole(one.file, state) : await this.readFile(one.file, one.kind, state, budget);
      budget -= took;
      bytes += took;
      if (state.offset < one.size) behind = true;
    }
    let rows = 0;
    for (const one of databases) rows += this.readOpenCode(one.file, one.sig, now);
    this.prune(now);
    if (bytes > 0 || rows > 0) this.save();
    return { providers, bytes, behind };
  }

  /**
   * Where Gemini CLI's sessions of each project folder lie: `tmp/<short id>/` (its `.project_root` names the folder, as
   * does the registry `projects.json`, `{ projects: { <folder>: <short id> } }`) or, in older versions,
   * `tmp/<sha-256 of the folder>/`. Returns the folder of a file under `tmp/` ('' where none says it).
   */
  private async geminiRoots(tmp: string): Promise<(name: string) => string> {
    const byId = new Map<string, string>();
    const registry = await readJsonFile(path.join(path.dirname(tmp), 'projects.json')).catch(() => null);
    const projects = registry && typeof registry === 'object' ? (registry as Record<string, unknown>)['projects'] : null;
    if (projects && typeof projects === 'object') {
      for (const [folder, id] of Object.entries(projects as Record<string, unknown>)) {
        if (!path.isAbsolute(folder)) continue;
        if (typeof id === 'string') byId.set(id, folder);
        byId.set(createHash('sha256').update(folder).digest('hex'), folder);
      }
    }
    const read = new Map<string, string>();
    for (const dir of await readdir(tmp).catch(() => [] as string[])) {
      const said = (await readFile(path.join(tmp, dir, '.project_root'), 'utf8').catch(() => '')).trim();
      if (path.isAbsolute(said) && !said.includes('\n')) read.set(dir, said.slice(0, 1024));
    }
    return (name) => {
      const dir = name.split(/[\\/]/)[0] ?? '';
      return read.get(dir) ?? byId.get(dir) ?? '';
    };
  }

  /** OpenCode's databases under its data folder, each with what says whether it changed (its and its log's sizes and times). */
  private async openCodeFiles(now: number): Promise<Array<{ file: string; sig: string }>> {
    const dir = this.openCodeDir();
    if (!dir) return [];
    const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => /^opencode(-[A-Za-z0-9._-]+)?\.db$/.test(name));
    const out: Array<{ file: string; sig: string }> = [];
    for (const name of names) {
      const file = path.join(dir, name);
      const st = await stat(file).catch(() => null);
      if (!st || !st.isFile()) continue;
      const wal = await stat(`${file}-wal`).catch(() => null);
      if (Math.max(st.mtimeMs, wal?.mtimeMs ?? 0) < now - LOG_KEEP_MS) continue;
      out.push({ file, sig: `${st.ino}:${st.size}:${Math.round(st.mtimeMs)}:${wal?.size ?? 0}:${Math.round(wal?.mtimeMs ?? 0)}` });
    }
    return out;
  }

  /**
   * The answers OpenCode's database gained since the last read: opened read-only, asked for the figures alone
   * (`OPENCODE_QUERIES`). A database that did not change is not opened; one that cannot be opened or asked (a newer
   * shape) counts nothing. Returns the rows read.
   */
  private readOpenCode(file: string, sig: string, now: number): number {
    const state = this.files.get(file);
    if (state?.sig === sig) return 0;
    let db: DatabaseSync | null = null;
    let rows = 0;
    let last = state?.offset ?? 0;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name?: unknown }>).map((one) => String(one.name)));
      const query = OPENCODE_QUERIES.find((one) => one.tables.every((table) => tables.has(table)));
      if (query) {
        for (const row of db.prepare(query.sql).iterate(Math.max(0, last - OVERLAP_MS), now - LOG_KEEP_MS) as Iterable<Record<string, unknown>>) {
          rows += 1;
          const updated = numberOf(row['updated']);
          if (Number.isFinite(updated) && updated > last) last = updated;
          const at = numberOf(row['at']);
          for (const usage of openCodeUsageOf({ ...row, at })) this.count(usage, `opencode:${typeof row['session'] === 'string' ? row['session'] : ''}`);
        }
      }
    } catch {
      // A database OpenCode holds in a shape not known here, or cannot be opened now: nothing is counted.
      rows = 0;
    } finally {
      try {
        db?.close();
      } catch {
        // Already closed.
      }
    }
    // The place kept: the last change read, and the database's signature.
    this.files.set(file, { size: 0, ino: 0, offset: last, sig });
    return rows;
  }

  /** An older Gemini CLI session, read whole (it is written whole); returns the bytes read. */
  private async readWhole(file: string, state: FileState): Promise<number> {
    if (state.size > WHOLE_MAX) {
      state.offset = state.size;
      return 0;
    }
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return 0;
    for (const usage of geminiFileUsage(text, state.cwd ?? '')) this.count(usage, file);
    state.offset = state.size;
    return state.size;
  }

  /** Reads one file from its place, up to `budget` bytes, whole lines only; returns the bytes read. */
  private async readFile(file: string, kind: Kind, state: FileState, budget: number): Promise<number> {
    const handle = await open(file, 'r').catch(() => null);
    if (!handle) return 0;
    let read = 0;
    try {
      let size = CHUNK;
      while (state.offset < state.size && read < budget) {
        const want = Math.min(size, state.size - state.offset);
        const buf = Buffer.alloc(want);
        const { bytesRead } = await handle.read(buf, 0, want, state.offset);
        if (bytesRead === 0) break;
        const chunk = bytesRead < want ? buf.subarray(0, bytesRead) : buf;
        const end = chunk.lastIndexOf(NEWLINE);
        if (end === -1) {
          // One line longer than the piece: a larger piece, up to a limit past which the line is passed over.
          if (state.offset + bytesRead >= state.size) break;
          if (size < LINE_MAX) {
            size *= 2;
            continue;
          }
          const skip = await this.nextLine(handle, state.offset + bytesRead, state.size);
          read += skip - state.offset;
          state.offset = skip;
          size = CHUNK;
          continue;
        }
        const whole = chunk.subarray(0, end + 1);
        if (kind === 'claude') this.markedLines(whole, CLAUDE_MARK_BYTES, (line) => claudeUsageOf(line), file);
        else if (kind === 'codex') this.codexLines(whole, state.carry ?? (state.carry = emptyCodexCarry()), file);
        else if (kind === 'gemini') this.markedLines(whole, GEMINI_MARK_BYTES, (line) => geminiUsageOf(line, state.cwd ?? ''), file);
        else if (kind === 'qwen') this.markedLines(whole, QWEN_MARK_BYTES, (line) => qwenUsageOf(line), file);
        else this.copilotLines(whole, state.copilot ?? (state.copilot = emptyCopilotCarry()), file);
        state.offset += end + 1;
        read += end + 1;
        size = CHUNK;
        await yieldToMain();
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
    return read;
  }

  /** Where the line after `from` begins (or the end), for a line too long to read. */
  private async nextLine(handle: Awaited<ReturnType<typeof open>>, from: number, size: number): Promise<number> {
    let at = from;
    const buf = Buffer.alloc(CHUNK);
    while (at < size) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(CHUNK, size - at), at);
      if (bytesRead === 0) return size;
      const nl = buf.subarray(0, bytesRead).indexOf(NEWLINE);
      if (nl !== -1) return at + nl + 1;
      at += bytesRead;
    }
    return size;
  }

  /** The lines that hold a usage (Claude Code's, Gemini CLI's, Qwen Code's): found by their mark, the rest of the piece not parsed. */
  private markedLines(buf: Buffer, mark: Buffer, usageOf: (line: string) => LogUsage[], file: string): void {
    let pos = 0;
    while (pos < buf.length) {
      const at = buf.indexOf(mark, pos);
      if (at === -1) return;
      const start = buf.lastIndexOf(NEWLINE, at) + 1;
      const end = buf.indexOf(NEWLINE, at);
      const stop = end === -1 ? buf.length : end;
      for (const usage of usageOf(buf.toString('utf8', Math.max(start, pos), stop))) this.count(usage, file);
      pos = stop + 1;
    }
  }

  /** Codex's lines of the kinds that matter (its model, its folder, its tokens); the rest not parsed. */
  private codexLines(buf: Buffer, carry: CodexCarry, file: string): void {
    let pos = 0;
    while (pos < buf.length) {
      const end = buf.indexOf(NEWLINE, pos);
      const stop = end === -1 ? buf.length : end;
      const line = buf.subarray(pos, stop);
      if (CODEX_MARKS.some((mark) => line.includes(mark))) for (const usage of codexUsageOf(line.toString('utf8'), carry)) this.count(usage, file);
      pos = stop + 1;
    }
  }

  /** Copilot CLI's session events that matter (its start, its shutdowns); the rest not parsed. */
  private copilotLines(buf: Buffer, carry: CopilotCarry, file: string): void {
    const session = path.basename(path.dirname(file));
    let pos = 0;
    while (pos < buf.length) {
      const end = buf.indexOf(NEWLINE, pos);
      const stop = end === -1 ? buf.length : end;
      const line = buf.subarray(pos, stop);
      if (COPILOT_MARK_BYTES.some((mark) => line.includes(mark))) for (const usage of copilotUsageOf(line.toString('utf8'), carry, session)) this.count(usage, file);
      pos = stop + 1;
    }
  }

  /** A request counted once (its key), in its bucket, and its folder noted with the session it came in (`session`). */
  private count(usage: LogUsage, session: string): void {
    if (usage.at < this.now() - LOG_KEEP_MS) return;
    if (usage.key !== null) {
      const hash = hashOf(usage.key);
      if (this.keys.has(hash)) return;
      this.keys.set(hash, hourOf(usage.at));
    }
    addToBuckets(this.buckets, usage);
    if (!usage.cwd) return;
    const id = `${usage.provider}\u0000${usage.cwd}`;
    const place = this.places.get(id) ?? { provider: usage.provider, cwd: usage.cwd, at: 0, sessions: [] };
    place.at = Math.max(place.at, usage.at);
    const hash = hashOf(session);
    if (!place.sessions.includes(hash)) place.sessions = [...place.sessions, hash].slice(-SESSIONS_MAX);
    this.places.set(id, place);
  }

  private prune(now: number): void {
    const since = now - LOG_KEEP_MS;
    for (const [id, bucket] of this.buckets) if (bucket.hour < since) this.buckets.delete(id);
    for (const [hash, hour] of this.keys) if (hour < since) this.keys.delete(hash);
    for (const [id, place] of this.places) if (place.at < since) this.places.delete(id);
  }

  /** The counts since `since` (hours that begin then or later), by hour, provider, model and folder. */
  async since(since: number): Promise<LogBucket[]> {
    await this.loaded;
    return [...this.buckets.values()].filter((bucket) => bucket.hour >= hourOf(since)).map((bucket) => ({ ...bucket }));
  }

  /** The folders the programs worked in since `since`, the last worked in first: folders only, from what was read. */
  async workedIn(since: number): Promise<LogFolder[]> {
    await this.loaded;
    return [...this.places.values()]
      .filter((place) => place.at >= since)
      .sort((a, b) => b.at - a.at)
      .map((place) => ({ provider: place.provider, cwd: place.cwd, at: place.at, sessions: place.sessions.length }));
  }

  private save(): void {
    if (this.saving) return;
    this.saving = setTimeout(() => {
      this.saving = null;
      void this.flushNow().catch((error: unknown) => console.warn('[agent-logs] the counts could not be saved:', error instanceof Error ? error.message : error));
    }, 2_000);
    this.saving.unref?.();
  }

  private async flushNow(): Promise<void> {
    await this.loaded;
    await writeJsonFileAtomic(this.deps.file, { version: 1, files: Object.fromEntries(this.files), buckets: [...this.buckets.values()], keys: Object.fromEntries(this.keys), places: [...this.places.values()] });
  }

  /** Saves at once (Mozel quits). */
  async flush(): Promise<void> {
    if (!this.saving) return;
    clearTimeout(this.saving);
    this.saving = null;
    await this.flushNow();
  }
}
