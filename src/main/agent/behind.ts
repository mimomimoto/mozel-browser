// What an agent left running: commands its shell tool started that still run when its turn has ended (Zeron's
// background processes). Each is shown in its conversation with the time it began, the ports it listens on (each
// opens as a tab: Mozel is the browser) and a Stop. Found with `ps` and `lsof` under the agent's program. Where the
// agent itself reports what it runs in the background (Claude Code's roster), a process is matched to its report by
// the command: then the end of what it prints can be shown (from the file the agent named), it is found while a turn
// still runs, and Stop asks the agent first (docs/decisions/0009-the-remaining-gaps.md). On Windows (decision 0010) the
// processes come from PowerShell's Win32_Process, the ports from Get-NetTCPConnection, and a stop is taskkill of the tree
// (Windows has no process groups); written from what those commands are documented to print, not run on Windows.

import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import path from 'node:path';
import type { AgentBackgroundTask, BehindProcess, OutputTail } from '../../shared/agent.ts';
import { outputTail } from '../../shared/ansi.ts';
import { commandPrintsSecrets, SECRET_OUTPUT_WITHHELD } from '../../shared/secret-commands.ts';

/** One line of `ps`. */
export interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
  /** How long it has run, in seconds. */
  seconds: number;
  /** Its terminal; null when it has none. */
  tty: string | null;
  command: string;
}

const PS = process.platform === 'darwin' ? '/bin/ps' : 'ps';
const LSOF = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof';
const FIELDS = 'pid=,ppid=,pgid=,etime=,tty=,command=';
export const PS_ARGS = process.platform === 'darwin' ? ['-axww', '-o', FIELDS] : ['-e', '-ww', '-o', FIELDS];

/** Windows: every process with its parent, when it began and its command line, as JSON (PowerShell 5.1 and 7 both). */
export const WIN_PROCS = ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress'];
/** Windows: the TCP ports listened on, with the process that listens. */
export const WIN_LISTENERS = ['-NoProfile', '-NonInteractive', '-Command', 'Get-NetTCPConnection -State Listen | Select-Object OwningProcess,LocalPort | ConvertTo-Json -Compress'];

/** A CIM date as PowerShell's ConvertTo-Json writes it: `/Date(ms)/` (5.1), an ISO time (7), or `{ value: … }`. */
export function cimDate(value: unknown): number | null {
  if (value && typeof value === 'object' && 'value' in value) return cimDate(value.value);
  if (typeof value !== 'string') return null;
  const ms = /^\/Date\((-?\d+)\)\/$/.exec(value)?.[1];
  if (ms !== undefined) return Number(ms);
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** JSON from ConvertTo-Json: one object for one row, a list for more, nothing for none. */
function rows(text: string): Array<Record<string, unknown>> {
  try {
    const value = JSON.parse(text.trim() || '[]') as unknown;
    const list = Array.isArray(value) ? value : [value];
    return list.filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object');
  } catch {
    return [];
  }
}

/** `WIN_PROCS` as `ps` lines: each process its own group (Windows has none), no terminal, its age from when it began. */
export function parseWindowsProcs(text: string, now: number): Proc[] {
  const out: Proc[] = [];
  for (const row of rows(text)) {
    const pid = row['ProcessId'];
    const ppid = row['ParentProcessId'];
    const began = cimDate(row['CreationDate']);
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0 || typeof ppid !== 'number' || began === null) continue;
    out.push({ pid, ppid, pgid: pid, seconds: Math.max(0, Math.round((now - began) / 1000)), tty: null, command: typeof row['CommandLine'] === 'string' ? row['CommandLine'] : '' });
  }
  return out;
}

/** `WIN_LISTENERS` as the ports each process listens on. */
export function parseWindowsListeners(text: string): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const row of rows(text)) {
    const pid = row['OwningProcess'];
    const port = row['LocalPort'];
    if (typeof pid !== 'number' || typeof port !== 'number' || pid <= 0 || port <= 0) continue;
    const list = out.get(pid) ?? [];
    if (!list.includes(port)) list.push(port);
    out.set(pid, list);
  }
  return out;
}

/**
 * The command a Windows shell was given: Git Bash's (`bash.exe -c '…'`, Claude Code's on Windows), PowerShell's
 * (`powershell.exe -Command …`, `pwsh -c …`) or cmd's (`cmd.exe /c …`); null for anything else.
 */
export function windowsShellCommand(line: string): string | null {
  const text = line.trim();
  const head = /^("([^"]+)"|(\S+))\s*/.exec(text);
  if (!head) return null;
  const program = (head[2] ?? head[3] ?? '').split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
  const rest = text.slice(head[0].length);
  const unquote = (words: string): string => {
    const w = words.trim();
    return w.length >= 2 && ((w.startsWith('"') && w.endsWith('"')) || (w.startsWith("'") && w.endsWith("'"))) ? w.slice(1, -1) : w;
  };
  // A Windows command line keeps the quotes `ps` shows without.
  if (program === 'bash' || program === 'sh') {
    const script = shellCommand(`bash ${rest}`);
    return script === null ? null : unquote(script) || null;
  }
  if (program === 'powershell' || program === 'pwsh') {
    const m = /(?:^|\s)-(?:Command|c)\s+([\s\S]+)$/i.exec(rest);
    return m ? unquote(m[1]!) || null : null;
  }
  if (program === 'cmd') {
    const m = /(?:^|\s)\/c\s+([\s\S]+)$/i.exec(rest);
    return m ? unquote(m[1]!) || null : null;
  }
  return null;
}

/** What starts with the program (its MCP servers, its helpers) is its own: a command is one begun this much later. */
export const LEFT_AFTER_S = 3;
/** Helpers an agent's program keeps beside it, which are its own and no command of the agent's. */
const OWN_HELPERS = new Set(['caffeinate']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
/** Programs that run a script: the script's name is what the process is. */
const RUNNERS = new Set(['node', 'bun', 'deno', 'python', 'python3']);
/** `ps` gives whole seconds, read at different moments: two readings this close in their start are one process. */
const SAME_START_MS = 4_000;
const KILL_AFTER_MS = 2_500;
const EVERY_MS = 3_000;
/** While one is being stopped it is looked for more often, so that it leaves the list soon after it is gone. */
const STOPPING_EVERY_MS = 500;
/** How long the agent is given to end a command it was asked to stop before Mozel ends it itself. */
const STOP_WAIT_MS = 3_000;

/**
 * A command without the login shell a program wraps it in (`/bin/zsh -lc 'npm run dev'`, as Codex names its commands):
 * Zeron's `shown_command`. Anything else is as it was.
 */
export function shownCommand(command: string): string {
  const text = command.trim();
  const m = / -lc | -c /.exec(text);
  if (!m) return text;
  const shell = path.basename(text.slice(0, m.index));
  if (!['bash', 'zsh', 'sh', 'fish', 'dash'].includes(shell)) return text;
  const rest = text.slice(m.index + m[0].length).trim();
  if (rest.length >= 2 && rest.startsWith("'") && rest.endsWith("'")) return rest.slice(1, -1).replace(/'\\''/g, "'");
  if (rest.length >= 2 && rest.startsWith('"') && rest.endsWith('"')) return rest.slice(1, -1);
  return rest;
}

/** A command as two programs may write it: the same words, however they are spaced, with or without a login shell around them. */
const sameCommand = (a: string, b: string): boolean => {
  const plain = (text: string): string => shownCommand(text).replace(/\s+/g, ' ');
  return plain(a) === plain(b);
};

/** How much of the end of a command's output is read: Zeron's 16 KB. */
export const TAIL_BYTES = 16 * 1024;

/**
 * The last `bytes` of a file, from the first whole line in them (all of a smaller file, and `cut` when it was larger);
 * null when it is no plain file or cannot be read. The file is the agent's word for where its command writes: it is
 * only read, never followed past what it names.
 */
export async function readTail(file: string, bytes = TAIL_BYTES): Promise<OutputTail | null> {
  if (!path.isAbsolute(file)) return null;
  const handle = await open(file, 'r').catch(() => null);
  if (handle === null) return null;
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    const start = Math.max(0, info.size - bytes);
    const buffer = Buffer.alloc(info.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start === 0) return { text, cut: false };
    const firstLine = text.indexOf('\n');
    return { text: firstLine < 0 ? '' : text.slice(firstLine + 1), cut: true };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** `[[dd-]hh:]mm:ss`, as `ps` prints how long a process has run. */
export function etimeSeconds(text: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3]) * 60 + Number(m[4]);
}

/** The lines of `ps … -o pid=,ppid=,pgid=,etime=,tty=,command=`. */
export function parsePs(text: string): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const seconds = etimeSeconds(m[4] ?? '');
    if (seconds === null) continue;
    const tty = m[5] === '??' || m[5] === '?' || m[5] === '-' ? null : (m[5] ?? null);
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), seconds, tty, command: (m[6] ?? '').trim() });
  }
  return out;
}

/** The first word of a shell line as the shell reads it: its quotes and escapes taken away. Null when a quote is not closed. */
export function shellWord(text: string): string | null {
  let at = 0;
  let word = '';
  while (at < text.length && !/\s/.test(text[at] ?? '')) {
    const ch = text[at] ?? '';
    if (ch === "'") {
      const end = text.indexOf("'", at + 1);
      if (end < 0) return null;
      word += text.slice(at + 1, end);
      at = end + 1;
    } else if (ch === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"') {
        if (text[end] === '\\' && '"\\$`'.includes(text[end + 1] ?? 'x')) {
          word += text[end + 1];
          end += 2;
        } else {
          word += text[end];
          end += 1;
        }
      }
      if (end >= text.length) return null;
      at = end + 1;
    } else if (ch === '\\' && at + 1 < text.length) {
      word += text[at + 1];
      at += 2;
    } else {
      word += ch;
      at += 1;
    }
  }
  return at === 0 ? null : word;
}

/**
 * The command a shell's line runs: `zsh -lc npm run dev` (`ps` joins the arguments with spaces), Claude Code's
 * `zsh -c source <snapshot> … && eval '<command>' && pwd -P >| <file>`, also behind `sandbox-exec … --`. Null when the
 * line is no shell running a command.
 */
export function shellCommand(line: string): string | null {
  const first = (s: string): string => s.split(/\s+/, 1)[0] ?? '';
  let rest = line.trim();
  if (path.basename(first(rest)) === 'sandbox-exec') {
    const at = rest.indexOf(' -- ');
    if (at < 0) return null;
    rest = rest.slice(at + 4).trim();
  }
  if (!SHELLS.has(path.basename(first(rest)))) return null;
  rest = rest.slice(first(rest).length);
  let flags = '';
  for (let m = /^\s+-([A-Za-z]+)(?=\s)/.exec(rest); m; m = /^\s+-([A-Za-z]+)(?=\s)/.exec(rest)) {
    flags += m[1];
    rest = rest.slice(m[0].length);
  }
  const script = rest.trim();
  if (!flags.includes('c') || script === '') return null;
  const evalAt = /(?:^|&&|;|\|\|)\s*eval\s+/.exec(script);
  if (evalAt) {
    const word = shellWord(script.slice(evalAt.index + evalAt[0].length));
    if (word !== null && word.trim() !== '') return word.trim();
  }
  return script;
}

/** What a process is by what it runs: the script's name for a runner (`node …/codex.js app-server` is codex). */
export function programName(command: string): string {
  // A word in double quotes is one word (a Windows path with a space: "C:\Program Files\nodejs\node.exe").
  const words = [...command.trim().matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? '');
  const [first = '', second = ''] = words;
  // The last part of a path at either slash, without Windows' ending for a program.
  const leaf = (word: string): string => (word.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '');
  const base = leaf(first);
  if (RUNNERS.has(base) && second !== '' && !second.startsWith('-')) return leaf(second).replace(/\.(?:[cm]?[jt]s|py)$/, '');
  return base;
}

/** The processes under `root` (its children, theirs, and so on), `root` itself not among them. */
export function under(procs: readonly Proc[], root: number): Proc[] {
  const children = new Map<number, Proc[]>();
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const out: Proc[] = [];
  const walk = (pid: number, depth: number): void => {
    if (depth > 64) return;
    for (const child of children.get(pid) ?? []) {
      out.push(child);
      walk(child.pid, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

/**
 * What an agent's program (`agent`) started through its shell tool: each process right under the program (or under a
 * process of the same program, as Codex's own binary is under its wrapper) that is a shell running a command, or that
 * has a terminal of its own (a command the program runs in one), begun at least LEFT_AFTER_S seconds after the program.
 */
export function leftBy(procs: readonly Proc[], agent: number, windows = false): Array<{ proc: Proc; command: string }> {
  const me = procs.find((p) => p.pid === agent);
  if (!me) return [];
  const name = programName(me.command);
  const own = new Set([agent]);
  for (const p of procs) if (p.ppid === agent && programName(p.command) === name) own.add(p.pid);
  const out: Array<{ proc: Proc; command: string }> = [];
  for (const p of procs) {
    if (!own.has(p.ppid) || own.has(p.pid) || OWN_HELPERS.has(path.basename(p.command.split(/\s+/, 1)[0] ?? ''))) continue;
    if (p.seconds > me.seconds - LEFT_AFTER_S) continue;
    const command = windows ? windowsShellCommand(p.command) : (shellCommand(p.command) ?? (p.tty !== null ? p.command : null));
    if (command !== null) out.push({ proc: p, command });
  }
  return out;
}

/** The ports each process listens on, from `lsof -nP -a -p <pids> -iTCP -sTCP:LISTEN -Fpn`. */
export function parseLsof(text: string): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let pid = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1)) || 0;
    else if (line.startsWith('n') && pid > 0) {
      const port = Number(/:(\d+)$/.exec(line)?.[1] ?? NaN);
      if (!Number.isInteger(port) || port <= 0) continue;
      const list = out.get(pid) ?? [];
      if (!list.includes(port)) list.push(port);
      out.set(pid, list);
    }
  }
  return out;
}

export interface BehindDeps {
  /** The process of a conversation's program while it runs; null when none runs. */
  pidOf: (threadId: string) => number | null;
  /** What runs behind a conversation changed. */
  changed: (threadId: string, list: BehindProcess[]) => void;
  /** Runs a program and gives its output ('' when it fails or finds nothing). */
  run?: (file: string, args: string[]) => Promise<string>;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  now?: () => number;
  everyMs?: number;
  /** Asks a conversation's agent to end a command it reports (Claude Code's `stop_task`); false when it cannot be asked. */
  stopTask?: (threadId: string, taskId: string) => boolean;
  /** The end of what a command the agent reports printed; null when the agent cannot tell. */
  taskOutput?: (threadId: string, taskId: string) => Promise<OutputTail | null>;
  /** How long the agent is given to end what it was asked to stop (tests give less). */
  stopWaitMs?: number;
  /** The system (tests give 'win32' to run Windows' way here). */
  platform?: NodeJS.Platform;
}

interface Known extends BehindProcess {
  pgid: number;
  /** The agent's own id for it, where it reports it as a background task of its own. */
  task: string | null;
}

const runFile = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 5_000, maxBuffer: 8 * 1024 * 1024 }, (_error, stdout) => resolve(typeof stdout === 'string' ? stdout : ''));
  });

export class Behind {
  private readonly known = new Map<string, Map<number, Known>>();
  /** What each conversation's agent last reported running in the background, with the program that said it. */
  private readonly reports = new Map<string, { agent: number | null; tasks: AgentBackgroundTask[] }>();
  /** What each conversation was last told, so that only a change is sent. */
  private readonly told = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private polling: Promise<void> | null = null;

  private readonly deps: BehindDeps;

  constructor(deps: BehindDeps) {
    this.deps = deps;
  }

  /** What runs behind a conversation, as last seen. */
  list(threadId: string): BehindProcess[] {
    return [...(this.known.get(threadId)?.values() ?? [])].map(({ pid, command, since, ports, output, stopping }) => ({ pid, command, since, ports: [...ports], output, stopping }));
  }

  /** Something runs behind it: its program is not put to rest (that would end what it started with it). */
  holds(threadId: string): boolean {
    return (this.known.get(threadId)?.size ?? 0) > 0;
  }

  /** A turn of the conversation ended: what its program started through its shell and still runs is now behind it. */
  async turnEnded(threadId: string): Promise<void> {
    const agent = this.deps.pidOf(threadId);
    if (agent === null) return;
    const procs = await this.procs();
    const now = this.now();
    this.keep(threadId, leftBy(procs, agent, this.windows), now);
    this.match(threadId);
    await this.poll();
  }

  /**
   * The agent reported what it runs in the background (all of it). A command it names is looked for among its program's
   * processes at once, also while a turn still runs (a command at work in the turn is not taken: only what matches).
   */
  async reported(threadId: string, tasks: AgentBackgroundTask[]): Promise<void> {
    const agent = this.deps.pidOf(threadId);
    if (tasks.length === 0) this.reports.delete(threadId);
    else this.reports.set(threadId, { agent, tasks: tasks.map((task) => ({ ...task })) });
    if (agent === null) return;
    if (this.unmatched(threadId).length > 0) {
      const procs = await this.procs();
      // What was reported may have changed while ps ran: the newest report decides.
      const wanted = this.unmatched(threadId);
      this.keep(threadId, leftBy(procs, agent, this.windows).filter(({ command }) => wanted.some((task) => sameCommand(task.command, command))), this.now());
    }
    this.match(threadId);
    await this.poll();
  }

  /** The end of what one prints, as a terminal would show it; null when its agent cannot tell (it reports no output). */
  async output(threadId: string, pid: number): Promise<OutputTail | null> {
    const known = this.known.get(threadId)?.get(pid);
    const task = known?.task ?? null;
    if (task === null || !this.deps.taskOutput) return null;
    // A command that prints secrets by nature keeps none of it here either (shared/secret-commands.ts): not read, not shown.
    if (known && commandPrintsSecrets(known.command)) return { text: SECRET_OUTPUT_WITHHELD, cut: false };
    const raw = await this.deps.taskOutput(threadId, task);
    if (raw === null) return null;
    const tail = outputTail(raw.text);
    return { text: tail.text, cut: raw.cut || tail.cut };
  }

  /**
   * Stops one, with what it started. Where its agent reports it, the agent is asked (it ends what it runs, and says
   * so); if it is still there a while later, or the agent cannot be asked, Mozel ends it. It reads "stopping" until it
   * is gone.
   */
  async stop(threadId: string, pid: number): Promise<void> {
    const known = this.known.get(threadId)?.get(pid);
    if (!known || known.stopping) return;
    known.stopping = true;
    this.tell();
    if (known.task !== null && this.deps.stopTask?.(threadId, known.task)) {
      setTimeout(() => void this.end(threadId, pid, false), this.deps.stopWaitMs ?? STOP_WAIT_MS).unref();
      this.soon();
      return;
    }
    await this.end(threadId, pid, false);
  }

  /** The conversation is gone: what it left running goes with it (Mozel ends it; the conversation's agent is not asked). */
  async gone(threadId: string): Promise<void> {
    for (const pid of [...(this.known.get(threadId)?.keys() ?? [])]) await this.end(threadId, pid, true);
    this.reports.delete(threadId);
    this.told.delete(threadId);
  }

  /** Processes found under a conversation's program, kept as what runs behind it. */
  private keep(threadId: string, found: ReadonlyArray<{ proc: Proc; command: string }>, now: number): void {
    const kept = this.known.get(threadId) ?? new Map<number, Known>();
    for (const { proc, command } of found) {
      if (!kept.has(proc.pid)) kept.set(proc.pid, { pid: proc.pid, pgid: proc.pgid, command, since: now - proc.seconds * 1000, ports: [], output: false, stopping: false, task: null });
    }
    if (kept.size > 0) this.known.set(threadId, kept);
  }

  /** What the agent reported, if the program that reported it still runs. */
  private reportOf(threadId: string): AgentBackgroundTask[] {
    const report = this.reports.get(threadId);
    return report && report.agent !== null && report.agent === this.deps.pidOf(threadId) ? report.tasks : [];
  }

  /** Reported commands no process is matched to yet. */
  private unmatched(threadId: string): AgentBackgroundTask[] {
    const taken = new Set([...(this.known.get(threadId)?.values() ?? [])].map((known) => known.task));
    return this.reportOf(threadId).filter((task) => task.command !== '' && !taken.has(task.id));
  }

  /** Each process takes the reported task with its command (one each, in the report's order); a task once taken stays. */
  private match(threadId: string): void {
    const kept = this.known.get(threadId);
    if (!kept) return;
    const tasks = this.reportOf(threadId);
    const taken = new Set([...kept.values()].map((known) => known.task));
    for (const known of [...kept.values()].sort((a, b) => a.since - b.since || a.pid - b.pid)) {
      if (known.task === null) {
        const task = tasks.find((candidate) => !taken.has(candidate.id) && candidate.command !== '' && sameCommand(candidate.command, known.command));
        if (task) {
          known.task = task.id;
          taken.add(task.id);
        }
      }
      if (tasks.some((task) => task.id === known.task && task.output)) known.output = true;
    }
  }

  /**
   * Ends one with what it started: asked to end, and made to a moment later if it has not. `drop`: it leaves the list
   * at once (its conversation is gone); otherwise it leaves when it is seen gone.
   */
  private async end(threadId: string, pid: number, drop: boolean): Promise<void> {
    const known = this.known.get(threadId)?.get(pid);
    if (!known) return;
    const procs = await this.procs();
    const now = this.now();
    const proc = procs.find((p) => p.pid === pid);
    const alive = proc !== undefined && this.same(proc, known.since, now);
    if (proc && alive) {
      const tree = [proc, ...under(procs, pid)].map((p) => ({ ...p, since: now - p.seconds * 1000 }));
      this.signal(proc, tree, 'SIGTERM');
      setTimeout(() => {
        void (async () => {
          const again = await this.procs();
          const later = this.now();
          const left = again.filter((p) => tree.some((t) => t.pid === p.pid && this.same(p, t.since, later)));
          if (left.length > 0) this.signal(proc, left, 'SIGKILL');
          await this.poll();
        })();
      }, KILL_AFTER_MS).unref();
    }
    if (drop || !alive) {
      this.known.get(threadId)?.delete(pid);
      if (this.known.get(threadId)?.size === 0) this.known.delete(threadId);
    }
    this.tell();
    if (!drop && alive) this.soon();
  }

  /** The app is going: everything left running goes with it (asked to end; the app does not wait to make it). */
  async shutdown(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.known.size === 0) return;
    const procs = await this.procs();
    const now = this.now();
    for (const kept of this.known.values()) {
      for (const known of kept.values()) {
        const proc = procs.find((p) => p.pid === known.pid);
        if (proc && this.same(proc, known.since, now)) this.signal(proc, [proc, ...under(procs, proc.pid)], 'SIGTERM');
      }
    }
    this.known.clear();
  }

  private same(proc: Proc, since: number, now: number): boolean {
    return Math.abs(now - proc.seconds * 1000 - since) <= SAME_START_MS;
  }

  /** To its group when it leads one (Claude Code's shells do), and to each process of its tree. Never to Mozel or to pid 1. */
  private signal(head: Proc, tree: readonly Proc[], name: NodeJS.Signals): void {
    const safe = (pid: number): boolean => pid > 1 && pid !== process.pid && pid !== process.ppid;
    // Windows has no groups and no signals: its tree is ended by taskkill, asked first and then forced.
    if (this.windows) {
      if (safe(head.pid)) void this.run('taskkill', ['/PID', String(head.pid), '/T', ...(name === 'SIGKILL' ? ['/F'] : [])]);
      return;
    }
    const kill = this.deps.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
    const send = (pid: number): void => {
      try {
        kill(pid, name);
      } catch {
        // Gone already.
      }
    };
    if (head.pgid === head.pid && safe(head.pid)) send(-head.pid);
    for (const proc of [...tree].reverse()) if (safe(proc.pid)) send(proc.pid);
  }

  /**
   * Looks again (one at a time). The clean-up is chained, not a `finally` inside the async body: a body that returns
   * before its first await would run that `finally` before `polling` is even set, and the stale promise would stay.
   */
  private poll(): Promise<void> {
    this.polling ??= this.look().finally(() => {
      this.polling = null;
      this.tell();
      this.schedule();
    });
    return this.polling;
  }

  private async look(): Promise<void> {
    if (this.known.size === 0) return;
    const procs = await this.procs();
    const now = this.now();
    const trees = new Map<number, number[]>();
    for (const [threadId, kept] of this.known) {
      for (const [pid, known] of kept) {
        const proc = procs.find((p) => p.pid === pid);
        if (!proc || !this.same(proc, known.since, now)) kept.delete(pid);
        else trees.set(pid, [pid, ...under(procs, pid).map((p) => p.pid)]);
      }
      if (kept.size === 0) this.known.delete(threadId);
    }
    const pids = [...trees.values()].flat();
    const ports = pids.length === 0 ? new Map<number, number[]>() : this.windows ? parseWindowsListeners(await this.run('powershell.exe', WIN_LISTENERS)) : parseLsof(await this.run(LSOF, ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-Fpn']));
    for (const kept of this.known.values()) {
      for (const known of kept.values()) known.ports = [...new Set((trees.get(known.pid) ?? []).flatMap((pid) => ports.get(pid) ?? []))].sort((a, b) => a - b);
    }
  }

  private tell(): void {
    for (const threadId of new Set([...this.told.keys(), ...this.known.keys()])) {
      const list = this.list(threadId);
      const sig = JSON.stringify(list);
      if (this.told.get(threadId) === sig) continue;
      if (list.length === 0) this.told.delete(threadId);
      else this.told.set(threadId, sig);
      this.deps.changed(threadId, list);
    }
  }

  private schedule(): void {
    if (this.timer || this.known.size === 0) return;
    const every = this.deps.everyMs ?? EVERY_MS;
    const stopping = [...this.known.values()].some((kept) => [...kept.values()].some((known) => known.stopping));
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.poll();
      },
      stopping ? Math.min(every, STOPPING_EVERY_MS) : every,
    );
    this.timer.unref();
  }

  /** Looks again soon: one is being stopped. */
  private soon(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.schedule();
  }

  private get windows(): boolean {
    return (this.deps.platform ?? process.platform) === 'win32';
  }

  /** Every process, as `ps` gives them (on Windows, as PowerShell does). */
  private async procs(): Promise<Proc[]> {
    return this.windows ? parseWindowsProcs(await this.run('powershell.exe', WIN_PROCS), this.now()) : parsePs(await this.run(PS, PS_ARGS));
  }

  private run(file: string, args: string[]): Promise<string> {
    return (this.deps.run ?? runFile)(file, args);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
