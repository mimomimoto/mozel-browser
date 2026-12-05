// Mozel's keeper (docs/decisions/0012-agent-keeper.md): a small program of Mozel's own that holds the agents' programs,
// so that a crash, an update or a quit of Mozel does not stop a turn. Plain Node, started by Mozel detached, one per
// profile. It speaks to Mozel alone, over one Unix socket in the profile (0600 in a 0700 folder), after both sides
// proved they hold the key Mozel keeps sealed in the Keychain; it listens on no port.
//
// Started as: mozel-keeper --dir <profile>/keeper --socket <path> --agents <profile>/agents --version <v>
//             [--notifier <Mozel Alerts.app>]
// with the key (32 bytes) on descriptor 3, read and closed before anything else.

import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, chmodSync, closeSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { encodeFrame, FrameReader, keeperProof, KEEPER_PROTOCOL, KEY_BYTES, mozelProof, newNonce, sameProof, toKeeper, AUTH_TIMEOUT_MS, type FromKeeper, type KeeperNotify, type ToKeeper } from '../shared/keeper-wire.ts';
import type { AgentEvent } from '../shared/agent.ts';
import { lifetime, IDLE_EXIT_MS } from './lifetime.ts';
import { noticeWords, NoticeGate, postNotice, type NoticeKind } from './notify.ts';
import { Run, runsOnDisk, settleLost, sweepRun, type RunRecord } from './runs.ts';
import { readJournal, type JournalLine } from './journal.ts';

const LOG_MAX_BYTES = 1024 * 1024;
const FAILURES_WINDOW_MS = 60_000;
const FAILURES_MAX = 3;
const REFUSE_MS = 10_000;
const TICK_MS = 5_000;
const SOCKET_CHECK_MS = 60_000;
const SWEEP_MS = 60 * 60 * 1000;
/** How long the programs are given to end when the keeper is stopped, before they are made to. */
const STOP_GRACE_MS = 2_000;

interface Options {
  dir: string;
  socket: string;
  agents: string;
  version: string;
  notifier: string | null;
}

function options(argv: readonly string[]): Options {
  const value = (name: string): string | null => {
    const at = argv.indexOf(name);
    return at === -1 ? null : (argv[at + 1] ?? null);
  };
  const dir = value('--dir');
  const socket = value('--socket');
  const agents = value('--agents');
  const notifier = value('--notifier');
  for (const one of [dir, socket, agents]) if (!one || !path.isAbsolute(one)) throw new Error('usage');
  return { dir: dir!, socket: socket!, agents: agents!, version: (value('--version') ?? '0').slice(0, 64), notifier: notifier && path.isAbsolute(notifier) ? notifier : null };
}

let logFile = '';
/** Kinds of events, ids, counts and error codes: never words, an environment, arguments or keys. */
function log(kind: string, fields: Record<string, string | number | boolean | null> = {}): void {
  if (!logFile) return;
  try {
    if (existsSync(logFile) && statSync(logFile).size > LOG_MAX_BYTES) renameSync(logFile, `${logFile}.1`);
    appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), kind, ...fields })}\n`, { mode: 0o600 });
  } catch {
    /* a log that cannot be written is no reason to stop */
  }
}

/** The key, from descriptor 3: read whole, then the descriptor is closed, before any program is started. */
function readKey(): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    const stream = createReadStream('', { fd: 3, autoClose: true });
    const timer = setTimeout(() => reject(new Error('no key')), 5_000);
    stream.on('data', (chunk) => parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    stream.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    stream.on('close', () => {
      clearTimeout(timer);
      const key = Buffer.concat(parts);
      if (key.length === KEY_BYTES) resolve(key);
      else reject(new Error('no key'));
    });
  });
}

/** A folder that is a folder (not a link), the user's own, giving nothing to group or others. */
function ownFolder(dir: string): boolean {
  try {
    const info = lstatSync(dir);
    return info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** One keeper a profile: `keeper.json`, made with O_EXCL. A file whose keeper is gone is stale and is replaced. */
function takeKeeperFile(file: string, version: string): boolean {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify({ version: 1, pid: process.pid, startedAt: Date.now(), build: version, protocol: KEEPER_PROTOCOL }));
      closeSync(fd);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let pid: number;
      try {
        pid = Number((JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }).pid) || 0;
      } catch {
        pid = 0;
      }
      if (pid > 1 && pid !== process.pid && alive(pid)) return false;
      try {
        unlinkSync(file);
      } catch {
        /* another keeper took it a moment ago: the next attempt says */
      }
    }
  }
  return false;
}

/** Whether a socket file answers (another keeper lives there) or refuses (it is stale). */
function answers(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(socket);
    probe.once('connect', () => {
      probe.destroy();
      resolve(true);
    });
    probe.once('error', () => resolve(false));
  });
}

interface Conn {
  socket: net.Socket;
  reader: FrameReader;
  state: 'hello' | 'auth' | 'ok';
  nonceMozel: string;
  nonceKeeper: string;
  timer: NodeJS.Timeout | null;
  chain: Promise<void>;
}

class Keeper {
  private readonly runs = new Map<string, Run>();
  /** Runs on disk that ended (here or in a keeper before): listed, followed from their journals, acknowledged. */
  private readonly dormant = new Map<string, { dir: string; record: RunRecord }>();
  private mozel: Conn | null = null;
  private mozelLeft = Date.now();
  private emptySince: number | null = Date.now();
  private retiring = false;
  private failures: number[] = [];
  private refuseUntil = 0;
  private server: net.Server | null = null;
  private socketIno = 0;
  private config: { notify: KeeperNotify; awake: boolean } = { notify: { asks: true, done: true, failed: true }, awake: false };
  private readonly gate = new NoticeGate();
  private caffeinate: ChildProcess | null = null;
  private stopping = false;

  private readonly opts: Options;
  private readonly key: Buffer;

  constructor(opts: Options, key: Buffer) {
    this.opts = opts;
    this.key = key;
  }

  private get runsDir(): string {
    return path.join(this.opts.dir, 'runs');
  }

  async begin(): Promise<void> {
    mkdirSync(this.runsDir, { recursive: true, mode: 0o700 });
    // What a keeper before this one held: ended by the writer locks' rule, and listed as lost.
    for (const { dir, record } of runsOnDisk(this.runsDir)) {
      if (record.state === 'live') {
        const said = await settleLost(dir, record, Date.now());
        log('run-lost', { run: record.run, restart: said.startsWith('The Mac') });
      }
      this.dormant.set(record.run, { dir, record });
    }
    await this.listen();
    // (The socket keeps the keeper alive; the timers do not.)
    for (const timer of [setInterval(() => this.tick(), TICK_MS), setInterval(() => void this.checkSocket(), SOCKET_CHECK_MS), setInterval(() => this.sweep(), SWEEP_MS)]) timer.unref();
    this.sweep();
    process.on('SIGTERM', () => void this.stopAll('The keeper was stopped (a restart of the Mac, a logout, or the user): the agent’s program went with it'));
    process.on('SIGINT', () => void this.stopAll('The keeper was stopped: the agent’s program went with it'));
    log('started', { pid: process.pid, protocol: KEEPER_PROTOCOL, lost: this.dormant.size });
  }

  // ----- the socket --------------------------------------------------------------------------------

  private async listen(): Promise<void> {
    const folder = path.dirname(this.opts.socket);
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!ownFolder(folder) || !ownFolder(this.opts.dir)) {
      log('folder-refused');
      throw new Error('folder');
    }
    if (existsSync(this.opts.socket)) {
      if (await answers(this.opts.socket)) {
        log('another-keeper');
        throw new Error('another');
      }
      unlinkSync(this.opts.socket);
    }
    const server = net.createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.opts.socket, () => resolve());
    });
    // Node makes it 0755 under the usual umask: put to 0600 at once (the folder's mode keeps others out meanwhile).
    chmodSync(this.opts.socket, 0o600);
    this.socketIno = statSync(this.opts.socket).ino;
    this.server = server;
  }

  /** Every minute: the socket is still its own (a tidied $TMPDIR, a file put in its place), or it listens again. */
  private async checkSocket(): Promise<void> {
    let ino: number;
    try {
      ino = statSync(this.opts.socket).ino;
    } catch {
      ino = 0;
    }
    if (ino === this.socketIno) return;
    log('socket-replaced');
    this.server?.close();
    this.server = null;
    try {
      if (ino !== 0) unlinkSync(this.opts.socket);
      await this.listen();
    } catch {
      log('relisten-failed');
    }
  }

  private accept(socket: net.Socket): void {
    const now = Date.now();
    if (now < this.refuseUntil) {
      socket.destroy();
      return;
    }
    const conn: Conn = { socket, reader: new FrameReader(), state: 'hello', nonceMozel: '', nonceKeeper: newNonce(), timer: null, chain: Promise.resolve() };
    conn.timer = setTimeout(() => this.refuse(conn, 'auth-timeout'), AUTH_TIMEOUT_MS);
    socket.on('data', (chunk: Buffer) => {
      let frames: unknown[];
      try {
        frames = conn.reader.push(chunk);
      } catch (error) {
        this.refuse(conn, (error as { code?: string }).code ?? 'bad-frame');
        return;
      }
      for (const frame of frames) {
        const message = toKeeper(frame);
        if (!message) {
          this.refuse(conn, 'bad-message');
          return;
        }
        conn.chain = conn.chain.then(() => this.handle(conn, message)).catch(() => this.refuse(conn, 'handler'));
      }
    });
    socket.on('error', () => undefined);
    socket.on('close', () => this.closed(conn));
  }

  /** A connection that broke the rules is closed; three that failed to prove the key in a minute, and none is taken for 10 s. */
  private refuse(conn: Conn, why: string): void {
    if (conn.socket.destroyed) return;
    if (conn.timer) clearTimeout(conn.timer);
    conn.timer = null;
    log('refused', { why });
    if (conn.state !== 'ok') {
      const now = Date.now();
      this.failures = [...this.failures.filter((at) => now - at < FAILURES_WINDOW_MS), now];
      if (this.failures.length >= FAILURES_MAX) {
        this.refuseUntil = now + REFUSE_MS;
        this.failures = [];
        log('refusing', { ms: REFUSE_MS });
      }
    }
    conn.socket.destroy();
  }

  private closed(conn: Conn): void {
    if (conn.timer) clearTimeout(conn.timer);
    if (this.mozel !== conn) return;
    this.mozel = null;
    this.mozelLeft = Date.now();
    for (const run of this.runs.values()) run.followed = false;
    this.touch();
    log('mozel-left');
  }

  private send(conn: Conn, message: FromKeeper): void {
    if (conn.socket.destroyed) return;
    try {
      conn.socket.write(encodeFrame(message));
    } catch {
      log('not-sent', { t: message.t });
    }
  }

  private async handle(conn: Conn, message: ToKeeper): Promise<void> {
    if (conn.socket.destroyed) return;
    // Before `auth` only `hello` and `auth` are taken, once each and in that order.
    if (conn.state === 'hello') {
      if (message.t !== 'hello' || !message.protocols.includes(KEEPER_PROTOCOL)) return this.refuse(conn, 'no-hello');
      conn.nonceMozel = message.nonce;
      conn.state = 'auth';
      this.send(conn, { t: 'hello', protocol: KEEPER_PROTOCOL, version: this.opts.version, build: this.opts.version, nonce: conn.nonceKeeper, mac: keeperProof(this.key, conn.nonceMozel, conn.nonceKeeper) });
      return;
    }
    if (conn.state === 'auth') {
      if (message.t !== 'auth' || !sameProof(message.mac, mozelProof(this.key, conn.nonceKeeper, conn.nonceMozel))) return this.refuse(conn, 'bad-proof');
      if (conn.timer) clearTimeout(conn.timer);
      conn.timer = null;
      conn.state = 'ok';
      // One Mozel at a time: a second is told so, and closed.
      if (this.mozel && !this.mozel.socket.destroyed) {
        this.send(conn, { t: 'busy' });
        conn.socket.end();
        log('busy');
        return;
      }
      this.mozel = conn;
      this.touch();
      log('mozel-came');
      return;
    }
    if (message.t === 'hello' || message.t === 'auth') return this.refuse(conn, 'twice');
    try {
      const data = await this.answer(conn, message);
      this.send(conn, { t: 'reply', req: message.req, data: data ?? {} });
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'failed';
      log('call-failed', { t: message.t, code });
      this.send(conn, { t: 'error', req: message.req, code, message: error instanceof Error ? error.message.slice(0, 500) : 'failed' });
    }
  }

  private async answer(conn: Conn, message: Exclude<ToKeeper, { t: 'hello' | 'auth' }>): Promise<unknown> {
    switch (message.t) {
      case 'ping':
        return {};
      case 'config':
        this.config = { notify: message.notify, awake: message.awake };
        this.awake();
        return {};
      case 'retire':
        this.retiring = true;
        this.tick();
        return {};
      case 'runs.list':
        return { runs: [...this.runs.values()].map((run) => run.info()).concat([...this.dormant.values()].filter(({ record }) => !this.runs.has(record.run)).map(({ dir, record }) => ({ run: record.run, thread: record.thread, driver: 'claude' as const, pid: null, startedAt: record.startedAt, state: record.state, n: readJournal(path.join(dir, 'events.jsonl')).last, busy: false, door: null, can: {} }))), mozelLeft: this.mozelLeft };
      case 'run.start':
        return this.start(conn, message);
      case 'run.follow':
        return this.follow(conn, message.run, message.after);
      case 'ack': {
        const run = this.runs.get(message.run);
        if (run) run.ack(message.n);
        else {
          const dormant = this.dormant.get(message.run);
          if (dormant && message.n > dormant.record.acked) {
            dormant.record.acked = message.n;
            writeFileSync(path.join(dormant.dir, 'run.json'), JSON.stringify(dormant.record), { mode: 0o600 });
          }
        }
        return {};
      }
      case 'run.title': {
        const run = this.need(message.run);
        run.title = message.title;
        return {};
      }
      case 'run.stop': {
        const run = this.runs.get(message.run);
        run?.stop(null);
        return {};
      }
      default:
        return this.need(message.run).call(message, this.opts.agents);
    }
  }

  private need(id: string): Run {
    const run = this.runs.get(id);
    if (!run || !run.live) throw Object.assign(new Error('That run is not here'), { code: 'no-run' });
    return run;
  }

  private start(conn: Conn, message: Extract<ToKeeper, { t: 'run.start' }>): unknown {
    // Retired (an update): it begins nothing more, and goes once its runs have ended; Mozel starts the next keeper.
    if (this.retiring) throw Object.assign(new Error('This keeper is going'), { code: 'retiring' });
    // One live run a conversation.
    const other = [...this.runs.values()].find((run) => run.live && run.record.thread === message.thread);
    if (other) throw Object.assign(new Error('That conversation has a run already'), { code: 'busy', run: other.id });
    if (this.runs.has(message.run) || this.dormant.has(message.run)) throw Object.assign(new Error('That run is taken'), { code: 'taken' });
    // The program: an absolute path to a regular, executable file; the folder: one that is there.
    const program = statSync(message.program, { throwIfNoEntry: false });
    if (!program?.isFile() || (program.mode & 0o111) === 0) throw Object.assign(new Error('The agent’s program is not there'), { code: 'no-program' });
    if (!statSync(message.cwd, { throwIfNoEntry: false })?.isDirectory()) throw Object.assign(new Error('The conversation’s folder is not there'), { code: 'no-folder' });
    const record: RunRecord = { version: 1, run: message.run, thread: message.thread, driver: 'claude', program: message.program, args: message.args.slice(0, 4).map((arg) => arg.slice(0, 1000)), cwd: message.cwd, pid: null, startedAt: Date.now(), state: 'live', endedAt: null, acked: 0 };
    const run = new Run(path.join(this.runsDir, message.run), record, {
      line: (one, line) => this.line(one, line),
      catalog: (one, catalog) => {
        if (one.followed && this.mozel) this.send(this.mozel, { t: 'catalog', run: one.id, catalog });
      },
      changed: () => {
        this.awake();
        this.touch();
      },
      event: (one, event) => this.notice(one, event),
      log,
      now: Date.now,
    });
    // Mozel started it: it follows it from its first event.
    run.followed = conn === this.mozel;
    this.runs.set(run.id, run);
    try {
      run.start(message);
    } catch (error) {
      this.runs.delete(run.id);
      throw error;
    }
    this.touch();
    return { pid: run.record.pid, can: run.info().can };
  }

  private line(run: Run, line: JournalLine): void {
    if (!run.followed || !this.mozel) return;
    if (line.x) this.send(this.mozel, { t: 'exited', run: run.id, n: line.n, said: line.x.said });
    else if (line.e) this.send(this.mozel, { t: 'ev', run: run.id, n: line.n, at: line.at, e: line.e });
  }

  /** Every event after `after` from the journal, then each new one as it comes, then once `caught-up`. */
  private follow(conn: Conn, id: string, after: number): unknown {
    const run = this.runs.get(id);
    const dormant = this.dormant.get(id);
    const dir = run?.dir ?? dormant?.dir;
    if (!dir) throw Object.assign(new Error('That run is not here'), { code: 'no-run' });
    // Read and sent at once, in one go: nothing can come in between (the keeper does one thing at a time).
    run?.journal.flush();
    const { lines, damaged } = readJournal(path.join(dir, 'events.jsonl'), after);
    if (damaged > 0) log('journal-damaged', { run: id, lines: damaged });
    for (const line of lines) {
      if (line.x) this.send(conn, { t: 'exited', run: id, n: line.n, said: line.x.said });
      else if (line.e) this.send(conn, { t: 'ev', run: id, n: line.n, at: line.at, e: line.e });
    }
    if (run) {
      run.followed = conn === this.mozel;
      if (run.catalog) this.send(conn, { t: 'catalog', run: id, catalog: run.catalog });
    }
    this.send(conn, { t: 'caught-up', run: id });
    return { lines: lines.length };
  }

  // ----- while Mozel is closed ---------------------------------------------------------------------

  private notice(run: Run, event: AgentEvent): void {
    if (this.mozel || !this.opts.notifier) return;
    const notify = this.config.notify;
    let kind: NoticeKind | null = null;
    // A card a host draws (a secret, a link, a report) asks something of the user as a question does.
    if (event.type === 'request' && notify.asks) kind = event.request.kind === 'permission' || event.request.kind === 'plan' ? event.request.kind : 'question';
    else if (event.type === 'turn-ended') kind = event.status === 'completed' && notify.done ? 'done' : event.status === 'failed' && notify.failed ? 'failed' : null;
    if (!kind || !this.gate.allows(run.id, Date.now())) return;
    postNotice(this.opts.notifier, noticeWords(kind, run.title, run.agent, run.record.thread), this.opts.dir, (ok) => log('notified', { run: run.id, kind: kind ?? '', ok }));
  }

  /** The Mac kept from idle sleep while a turn is at work, where the user lets it be (`caffeinate -i -w <keeper>`). */
  private awake(): void {
    const want = this.config.awake && [...this.runs.values()].some((run) => run.live && run.busy);
    if (want && !this.caffeinate && process.platform === 'darwin') {
      this.caffeinate = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
      this.caffeinate.on('exit', () => (this.caffeinate = null));
    } else if (!want && this.caffeinate) {
      this.caffeinate.kill();
      this.caffeinate = null;
    }
  }

  // ----- lifetime ----------------------------------------------------------------------------------

  private touch(): void {
    const empty = !this.mozel && ![...this.runs.values()].some((run) => run.live);
    if (!empty) this.emptySince = null;
    else this.emptySince ??= Date.now();
  }

  private tick(): void {
    if (this.stopping) return;
    this.touch();
    const live = [...this.runs.values()].filter((run) => run.live);
    const verdict = lifetime({ now: Date.now(), live: live.map((run) => ({ run: run.id, busy: run.busy, asking: run.asking.size > 0 })), mozel: this.mozel !== null, mozelLeft: this.mozelLeft, emptySince: this.emptySince, retiring: this.retiring });
    if (verdict.kind === 'exit') {
      log('exit', { why: verdict.why });
      this.end(0);
    } else if (verdict.kind === 'stop-at-rest') {
      for (const id of verdict.runs) this.runs.get(id)?.stop('Ended after a day without Mozel: it was at rest');
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, { dir, record }] of [...this.dormant]) {
      if (sweepRun(dir, record, readJournal(path.join(dir, 'events.jsonl')).last, now)) this.dormant.delete(id);
    }
    for (const [id, run] of [...this.runs]) {
      if (!run.live && sweepRun(run.dir, run.record, run.journal.last, now)) this.runs.delete(id);
    }
  }

  /** Stopped (SIGTERM): every program is ended, every journal says so and is synced, then the keeper goes. */
  async stopAll(said: string): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    const pids = [...this.runs.values()].filter((run) => run.live && run.record.pid !== null).map((run) => run.record.pid!);
    for (const run of this.runs.values()) run.stop(said);
    log('stopped', { runs: pids.length });
    const until = Date.now() + STOP_GRACE_MS;
    while (pids.some(alive) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
    for (const pid of pids)
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    this.end(0);
  }

  private end(code: number): void {
    this.caffeinate?.kill();
    for (const run of this.runs.values()) run.journal.close();
    try {
      if (this.server && statSync(this.opts.socket).ino === this.socketIno) unlinkSync(this.opts.socket);
    } catch {
      /* gone already */
    }
    this.server?.close();
    try {
      const kept = JSON.parse(readFileSync(path.join(this.opts.dir, 'keeper.json'), 'utf8')) as { pid?: unknown };
      if (kept.pid === process.pid) unlinkSync(path.join(this.opts.dir, 'keeper.json'));
    } catch {
      /* gone already */
    }
    process.exit(code);
  }
}

async function main(): Promise<void> {
  const opts = options(process.argv.slice(2));
  logFile = path.join(opts.dir, 'keeper.log');
  // The key first, and its descriptor closed, before anything is started (no agent inherits it).
  const key = await readKey();
  if (!ownFolder(opts.dir)) {
    log('folder-refused');
    process.exit(3);
  }
  if (!takeKeeperFile(path.join(opts.dir, 'keeper.json'), opts.version)) {
    log('another-keeper');
    process.exit(0);
  }
  const keeper = new Keeper(opts, key);
  process.on('uncaughtException', (error) => {
    log('crash', { name: error.name, code: (error as NodeJS.ErrnoException).code ?? null });
    process.exit(70);
  });
  await keeper.begin().catch((error: unknown) => {
    log('start-failed', { code: (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message.slice(0, 20) : 'unknown') });
    try {
      unlinkSync(path.join(opts.dir, 'keeper.json'));
    } catch {
      /* gone */
    }
    process.exit(4);
  });
}

export { IDLE_EXIT_MS };

if (process.argv.includes('--dir')) void main();
