// The sessions the agent CLIs keep on this Mac, read for one thing: the folder each session worked in and when, so the
// desk can offer the folders the agents worked in. Gemini CLI `<home>/.gemini/tmp/<project>/chats/**/*.jsonl` (and older
// `*.json`), Qwen Code `<home>/.qwen/projects/*/chats/*.jsonl`, GitHub Copilot CLI
// `<home>/.copilot/session-state/<session>/events.jsonl`, and OpenCode's database `<home>/.local/share/opencode/opencode*.db`
// (read-only, the session table's folder and times). Claude Code's and Codex's sessions are listed by
// main/cli-sessions.ts.
//
// A session's time is its file's last change (for OpenCode, the session's last update). Its folder comes from where a
// Gemini CLI file lies, from the first line of a Qwen Code or Copilot CLI file that names one (shared/agent-logs.ts,
// at most the first megabyte of a file is looked at), or from OpenCode's session table. Nothing is written to disk:
// what was found lives in memory for the run (an `agent-logs.json` an earlier build kept is neither read nor written).
// Files untouched for 31 days are skipped. An unknown format or an unreadable file gives no folder and logs nothing.

import { createHash } from 'node:crypto';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { copilotCwdOf, CWD_MARK, LOG_KEEP_MS, qwenCwdOf } from '../shared/agent-logs.ts';

interface AgentLogsDeps {
  /** The home folder the programs keep their logs under (`os.homedir()`); null: no logs are read. */
  home: () => string | null;
  now?: () => number;
}

/** A read's result: which programs keep sessions here. */
interface LogsRead {
  providers: string[];
}

/** A folder a program worked in: when last, and in how many sessions. */
interface LogFolder {
  provider: string;
  cwd: string;
  at: number;
  sessions: number;
}

/** A session file: its folder ('' while not found), how far its head was looked through, and its last change. */
interface FileState {
  provider: string;
  ino: number;
  offset: number;
  cwd: string;
  at: number;
}

/** How a program's session files give their folder: from a line, or from where the file lies. */
type Kind = 'gemini' | 'qwen' | 'copilot';

/** The most of a file's head looked through for its folder. */
const HEAD_MAX = 1024 * 1024;
const NEWLINE = 10;
const CWD_MARK_BYTES = Buffer.from(CWD_MARK);
const yieldToMain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A Gemini CLI or Qwen Code session file: under a `chats` folder, not a backup or a partial copy. */
const geminiFile = (name: string): boolean => /(^|[\\/])chats[\\/].+\.jsonl?$/.test(name) && !/\.(unreadable|tmp)-/.test(name);
const qwenFile = (name: string): boolean => /(^|[\\/])chats[\\/][^\\/]+\.jsonl$/.test(name);
const copilotFile = (name: string): boolean => /^[^\\/]+[\\/]events\.jsonl$/.test(name);

/**
 * OpenCode's sessions, queried from the database: a session's folder and its last update (its own, or its newest
 * message's), and nothing else. 2.x has `session_v2` and `session_message`; 1.x has `session` and `message`. `?1`: the
 * oldest moment looked at.
 */
const OPENCODE_QUERIES: ReadonlyArray<{ tables: readonly [string, string]; sql: string }> = [
  {
    tables: ['session_v2', 'session_message'],
    sql: `SELECT cwd, at FROM (SELECT s.directory AS cwd, max(s.time_updated, coalesce((SELECT max(m.time_updated) FROM session_message m WHERE m.session_id = s.id), 0)) AS at FROM session_v2 s) WHERE at >= ?1`,
  },
  {
    tables: ['session', 'message'],
    sql: `SELECT cwd, at FROM (SELECT s.directory AS cwd, max(s.time_updated, coalesce((SELECT max(m.time_updated) FROM message m WHERE m.session_id = s.id), 0)) AS at FROM session s) WHERE at >= ?1`,
  },
];
const numberOf = (value: unknown): number => (typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : NaN);

export class AgentLogs {
  private files = new Map<string, FileState>();
  /** OpenCode's sessions per database, with the database's change signature. */
  private databases = new Map<string, { sig: string; sessions: Array<{ cwd: string; at: number }> }>();
  private reading: Promise<LogsRead> | null = null;
  private readonly deps: AgentLogsDeps;
  private readonly now: () => number;

  constructor(deps: AgentLogsDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** The programs' session folders under the home, each with a filter for its session files. */
  private folders(): Array<{ provider: string; kind: Kind; dir: string; take: (name: string) => boolean }> {
    const home = this.deps.home();
    if (!home) return [];
    return [
      { provider: 'gemini', kind: 'gemini', dir: path.join(home, '.gemini', 'tmp'), take: geminiFile },
      { provider: 'qwen', kind: 'qwen', dir: path.join(home, '.qwen', 'projects'), take: qwenFile },
      { provider: 'copilot', kind: 'copilot', dir: path.join(home, '.copilot', 'session-state'), take: copilotFile },
    ];
  }

  /** OpenCode's data folder under the home (the XDG data home, which OpenCode uses on every platform). */
  private openCodeDir(): string | null {
    const home = this.deps.home();
    return home ? path.join(home, '.local', 'share', 'opencode') : null;
  }

  /** Looks at the sessions again: new files, files that changed, OpenCode's database when it changed. Concurrent calls share one read. */
  read(): Promise<LogsRead> {
    this.reading ??= this.readOnce().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async readOnce(): Promise<LogsRead> {
    const now = this.now();
    const providers: string[] = [];
    const live = new Set<string>();
    for (const { provider, kind, dir, take } of this.folders()) {
      const names = await readdir(dir, { recursive: true }).catch(() => null);
      if (names === null) continue;
      const sessions = names.filter(take);
      if (sessions.length === 0) continue;
      providers.push(provider);
      const roots = kind === 'gemini' ? await this.geminiRoots(dir) : null;
      for (const name of sessions) {
        const file = path.join(dir, name);
        const st = await stat(file).catch(() => null);
        if (!st || !st.isFile() || st.mtimeMs < now - LOG_KEEP_MS) continue;
        live.add(file);
        let state = this.files.get(file);
        // A new or replaced (other inode) file is looked at from its start.
        if (!state || state.ino !== st.ino) state = { provider, ino: st.ino, offset: 0, cwd: '', at: 0 };
        state.at = st.mtimeMs;
        if (roots) state.cwd = roots(name);
        else if (state.cwd === '' && state.offset < Math.min(st.size, HEAD_MAX)) {
          await this.findCwd(file, kind, state, Math.min(st.size, HEAD_MAX));
          await yieldToMain();
        }
        this.files.set(file, state);
      }
    }
    for (const file of [...this.files.keys()]) if (!live.has(file)) this.files.delete(file);
    if (await this.readOpenCode(now)) providers.push('opencode');
    return { providers };
  }

  /**
   * Where Gemini CLI keeps each project's sessions: `tmp/<short id>/` (named by its `.project_root`, and by the registry
   * `projects.json`, `{ projects: { <folder>: <short id> } }`) or, in older versions, `tmp/<sha-256 of the folder>/`.
   * Returns a function giving the project folder of a file under `tmp/` ('' when unknown).
   */
  private async geminiRoots(tmp: string): Promise<(name: string) => string> {
    const byId = new Map<string, string>();
    const registry = await readFile(path.join(path.dirname(tmp), 'projects.json'), 'utf8')
      .then((text) => JSON.parse(text) as unknown)
      .catch(() => null);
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

  /**
   * Looks through a file's head (whole lines, up to `limit` bytes) for the first line that names its folder. A line not
   * yet ended waits for the next read.
   */
  private async findCwd(file: string, kind: Kind, state: FileState, limit: number): Promise<void> {
    const handle = await open(file, 'r').catch(() => null);
    if (!handle) return;
    try {
      const want = limit - state.offset;
      const buf = Buffer.alloc(want);
      const { bytesRead } = await handle.read(buf, 0, want, state.offset);
      const chunk = buf.subarray(0, bytesRead);
      const end = chunk.lastIndexOf(NEWLINE);
      if (end === -1) {
        // No whole line in the head: a file at its limit is given up on, a shorter one waits to grow.
        if (state.offset + bytesRead >= HEAD_MAX) state.offset = HEAD_MAX;
        return;
      }
      const whole = chunk.subarray(0, end + 1);
      let pos = 0;
      while (pos < whole.length) {
        const at = whole.indexOf(CWD_MARK_BYTES, pos);
        if (at === -1) break;
        const start = whole.lastIndexOf(NEWLINE, at) + 1;
        const stop = whole.indexOf(NEWLINE, at);
        const line = whole.toString('utf8', Math.max(start, pos), stop);
        const cwd = kind === 'qwen' ? qwenCwdOf(line) : copilotCwdOf(line);
        if (cwd !== '') {
          state.cwd = cwd;
          break;
        }
        pos = stop + 1;
      }
      state.offset += end + 1;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  /**
   * OpenCode's sessions: each database under its data folder that changed since the last read (sizes and times of it
   * and its log) is opened read-only and asked for its sessions' folders and times alone (`OPENCODE_QUERIES`). One that
   * cannot be opened or queried (a newer schema) gives nothing. Returns whether any database is there.
   */
  private async readOpenCode(now: number): Promise<boolean> {
    const dir = this.openCodeDir();
    const names = dir ? (await readdir(dir).catch(() => [] as string[])).filter((name) => /^opencode(-[A-Za-z0-9._-]+)?\.db$/.test(name)) : [];
    const live = new Set<string>();
    for (const name of names) {
      const file = path.join(dir ?? '', name);
      const st = await stat(file).catch(() => null);
      if (!st || !st.isFile()) continue;
      const wal = await stat(`${file}-wal`).catch(() => null);
      if (Math.max(st.mtimeMs, wal?.mtimeMs ?? 0) < now - LOG_KEEP_MS) continue;
      live.add(file);
      const sig = `${st.ino}:${st.size}:${Math.round(st.mtimeMs)}:${wal?.size ?? 0}:${Math.round(wal?.mtimeMs ?? 0)}`;
      if (this.databases.get(file)?.sig === sig) continue;
      this.databases.set(file, { sig, sessions: this.openCodeSessions(file, now) });
    }
    for (const file of [...this.databases.keys()]) if (!live.has(file)) this.databases.delete(file);
    return live.size > 0;
  }

  private openCodeSessions(file: string, now: number): Array<{ cwd: string; at: number }> {
    let db: DatabaseSync | null = null;
    const out: Array<{ cwd: string; at: number }> = [];
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name?: unknown }>).map((one) => String(one.name)));
      const query = OPENCODE_QUERIES.find((one) => one.tables.every((table) => tables.has(table)));
      if (query) {
        for (const row of db.prepare(query.sql).iterate(now - LOG_KEEP_MS) as Iterable<Record<string, unknown>>) {
          const at = numberOf(row['at']);
          const cwd = typeof row['cwd'] === 'string' ? row['cwd'].slice(0, 1024) : '';
          if (Number.isFinite(at) && cwd !== '') out.push({ cwd, at });
        }
      }
    } catch {
      // An unknown schema, or the database cannot be opened now: nothing.
      return [];
    } finally {
      try {
        db?.close();
      } catch {
        // Already closed.
      }
    }
    return out;
  }

  /** The folders the programs worked in since `since`, most recent first. */
  workedIn(since: number): Promise<LogFolder[]> {
    const places = new Map<string, LogFolder>();
    const add = (provider: string, cwd: string, at: number): void => {
      if (!cwd || at < since) return;
      const id = `${provider}\u0000${cwd}`;
      const place = places.get(id) ?? { provider, cwd, at: 0, sessions: 0 };
      place.at = Math.max(place.at, at);
      place.sessions += 1;
      places.set(id, place);
    };
    for (const state of this.files.values()) add(state.provider, state.cwd, state.at);
    for (const { sessions } of this.databases.values()) for (const one of sessions) add('opencode', one.cwd, one.at);
    return Promise.resolve([...places.values()].sort((a, b) => b.at - a.at));
  }
}
