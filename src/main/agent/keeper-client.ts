// Mozel's side of the keeper (docs/decisions/0012-agent-keeper.md): finds the keeper of the profile or starts it,
// proves the key, and carries the runs' messages. One connection, owned by main; no window, page or agent is ever
// told the socket's path or the key. The runs themselves are main/agent/kept-driver.ts.
//
// - The key is 32 bytes made the first time a keeper is needed, kept as `keeper/key.sealed` (sealed with safeStorage,
//   the Keychain item that seals cookies): read when the keeper is first needed, never at startup.
// - The keeper is started by its absolute path (the app bundle's `Contents/Helpers/mozel-keeper` in a packaged build,
//   after its signature was checked), detached, with a small fixed environment, stdout and stderr to `keeper.log`,
//   and the key on descriptor 3, which Mozel writes and closes.
// - Every message from the keeper is checked against its schema (shared/keeper-wire.ts): what is not one closes the
//   connection.

import { execFile, spawn } from 'node:child_process';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { encodeFrame, FrameReader, fromKeeper, keeperProof, KEY_BYTES, MOZEL_PROTOCOLS, mozelProof, newKey, newNonce, runsFromReply, sameProof, socketPath, type FromKeeper, type KeeperNotify, type RunInfo, type ToKeeper } from '../../shared/keeper-wire.ts';

/** How long a call waits for its reply. */
const CALL_TIMEOUT_MS = 30_000;
const PING_MS = 5_000;
/** A keeper that has not answered this long is said not to answer (never ended by Mozel while it holds runs). */
const UNANSWERED_MS = 15_000;
/** How long a keeper just started is given to listen. */
const LISTEN_WAIT_MS = 10_000;
/** After a keeper went, the next is started after 1 s, 2 s, then 4 s; after three in ten minutes Mozel stops trying. */
const RESTART_STEPS_MS = [1_000, 2_000, 4_000];
const RESTARTS_WINDOW_MS = 10 * 60_000;
const LOG_MAX_BYTES = 1024 * 1024;

export interface KeeperProgram {
  /** The file that runs the keeper: an absolute path, never one found on PATH. */
  file: string;
  /** Arguments before the keeper's own (the script, when Electron runs it as Node). */
  args: string[];
  /** What the fixed environment gets besides (ELECTRON_RUN_AS_NODE from source). */
  env: Record<string, string>;
}

export interface KeeperSeal {
  available: () => boolean;
  encrypt: (text: string) => Buffer;
  decrypt: (data: Buffer) => string;
}

export interface KeeperClientDeps {
  /** `<profile>/keeper`. */
  dir: string;
  /** `<profile>/agents` (the keeper reads a message's pictures only from its conversation's folder there). */
  agentsDir: string;
  version: string;
  program: () => KeeperProgram | null;
  /** Checks the keeper's signature before it is first started (a packaged build); false refuses to start it. */
  verify?: (file: string) => Promise<boolean>;
  seal: KeeperSeal;
  /** The notifier the keeper tells the user with while Mozel is closed; null: none. */
  notifier: () => string | null;
  /** What the window is told: the keeper does not answer, answers again, cannot be spoken to, or cannot be started. */
  said?: (what: 'unresponsive' | 'answering' | 'refused' | 'busy' | 'failed', detail: string) => void;
  /** A live run's door token, which the keeper kept while Mozel was closed: given back to the door. */
  restoreDoor?: (thread: string, grant: { url: string; token: string }) => void;
}

/** What a run's session hears from the keeper. */
export interface RunListener {
  event: (n: number, at: number, event: Extract<FromKeeper, { t: 'ev' }>['e']) => void;
  exited: (n: number, said: string | null) => void;
  catalog: (catalog: Extract<FromKeeper, { t: 'catalog' }>['catalog']) => void;
  facts: (can: { steer?: boolean }) => void;
  caughtUp: () => void;
  /** The connection went (the keeper crashed, or did not answer): the session looks for its run again. */
  lost: () => void;
  /** Mozel lets go of the keeper (it quits): what the session does by itself ends; the run goes on there. */
  detached: () => void;
}

type Outgoing = Exclude<ToKeeper, { t: 'hello' | 'auth' }> extends infer M ? (M extends { req: number } ? Omit<M, 'req'> : never) : never;

interface Link {
  socket: net.Socket;
  next: number;
  pending: Map<number, { resolve: (data: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>;
  lastHeard: number;
  ping: NodeJS.Timeout;
  unanswered: boolean;
}

export class KeeperError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * The code requirement the keeper's signature must meet, as the packaged build wrote it into its own package.json
 * (`mozel.keeperRequirement`: Mozel's team and the keeper's identifier, or the keeper's own hash in a build signed ad
 * hoc). That file is inside the app's sealed archive. Null when there is none (no keeper is started then).
 */
export function keeperRequirement(packageFile: string): string | null {
  try {
    const kept = (JSON.parse(readFileSync(packageFile, 'utf8')) as { mozel?: { keeperRequirement?: unknown } }).mozel?.keeperRequirement;
    return typeof kept === 'string' && kept.length > 0 && kept.length < 1000 ? kept : null;
  } catch {
    return null;
  }
}

/** Whether a file's signature meets a requirement (`codesign --verify --strict -R=…`). */
export function verifySignature(file: string, requirement: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('/usr/bin/codesign', ['--verify', '--strict', `-R=${requirement}`, file], { timeout: 20_000 }, (error) => resolve(error === null));
  });
}

/** A folder that is a folder (not a link), the user's own, giving nothing to group or others. */
export function ownFolder(dir: string): boolean {
  try {
    const info = lstatSync(dir);
    return info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

export class KeeperClient {
  private link: Promise<Link> | null = null;
  private live: Link | null = null;
  private readonly listeners = new Map<string, RunListener>();
  private key: Buffer | null = null;
  private verified = false;
  private restarts: number[] = [];
  private stoppedTrying = false;
  /** Mozel is quitting: a connection that closes now is no keeper that went. */
  private closing = false;
  /** When this Mozel began (what tells a quick reconnect from Mozel opened again). */
  readonly began = Date.now();
  /** The build of the keeper spoken to last. */
  keeperVersion: string | null = null;
  /** The protocol of the keeper spoken to last (its `hello`): what may be sent to it (`USAGE_ASK_PROTOCOL`). */
  keeperProtocol: number | null = null;

  private readonly deps: KeeperClientDeps;

  constructor(deps: KeeperClientDeps) {
    this.deps = deps;
  }

  /** The socket's path for this profile. */
  socket(): string {
    let real: string;
    try {
      real = realpathSync(path.dirname(this.deps.dir));
    } catch {
      real = path.dirname(this.deps.dir);
    }
    return socketPath(this.deps.dir, real, os.tmpdir());
  }

  /** Whether a run the keeper held is on disk as live (it runs, or a keeper went holding it): what Mozel opens with. */
  hasLiveRuns(): boolean {
    const runs = path.join(this.deps.dir, 'runs');
    let names: string[];
    try {
      names = readdirSync(runs);
    } catch {
      return false;
    }
    return names.some((name) => {
      try {
        return (JSON.parse(readFileSync(path.join(runs, name, 'run.json'), 'utf8')) as { state?: unknown }).state === 'live';
      } catch {
        return false;
      }
    });
  }

  listen(run: string, listener: RunListener): void {
    this.listeners.set(run, listener);
  }

  forget(run: string): void {
    this.listeners.delete(run);
  }

  /** Sends a call and waits for its reply's data. Connects (and starts a keeper) first where needed. */
  async call(message: Outgoing): Promise<unknown> {
    const link = await this.connect();
    return this.callOn(link, message);
  }

  /** A run taken up again was started with the door's token: the door has it again, so that the same program's calls work. */
  restoreDoor(thread: string, grant: { url: string; token: string } | null): void {
    if (grant) this.deps.restoreDoor?.(thread, grant);
  }

  /** A keeper of another build (Mozel was updated) begins nothing new: once it holds no live run it is retired. */
  private async retireIfOld(link: Link, version: string): Promise<void> {
    if (version === this.deps.version) return;
    const list = runsFromReply(await this.callOn(link, { t: 'runs.list' }).catch(() => null));
    if (list && !list.runs.some((run) => run.state === 'live')) await this.callOn(link, { t: 'retire' }).catch(() => undefined);
  }

  /** Every run the keeper holds or has on disk. */
  async runs(): Promise<{ runs: RunInfo[]; mozelLeft: number | null }> {
    const data = await this.call({ t: 'runs.list' });
    const list = runsFromReply(data);
    if (!list) throw new KeeperError('bad-reply', 'The keeper’s list of runs could not be read');
    return list;
  }

  /** Mozel is about to quit: the connection that closes is not a keeper that went. */
  close(): void {
    this.closing = true;
    for (const listener of [...this.listeners.values()]) listener.detached();
    this.live?.socket.end();
    // (One still being opened is ended once it is.)
    this.link?.then(
      (link) => link.socket.end(),
      () => undefined,
    );
  }

  private callOn(link: Link, message: Outgoing): Promise<unknown> {
    const req = (link.next += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        link.pending.delete(req);
        reject(new KeeperError('timeout', 'The keeper did not answer'));
      }, CALL_TIMEOUT_MS);
      timer.unref();
      link.pending.set(req, { resolve, reject, timer });
      try {
        link.socket.write(encodeFrame({ ...message, req }));
      } catch (error) {
        clearTimeout(timer);
        link.pending.delete(req);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private connect(): Promise<Link> {
    // Quitting: nothing is begun again (a save's acknowledgement on the way out would open a connection anew).
    if (this.closing) return Promise.reject(new KeeperError('closing', 'Mozel is quitting'));
    if (this.link) return this.link;
    const attempt = this.open().catch((error: unknown) => {
      if (this.link === attempt) this.link = null;
      throw error;
    });
    this.link = attempt;
    return attempt;
  }

  private async open(): Promise<Link> {
    if (this.stoppedTrying) throw new KeeperError('stopped', 'Mozel’s keeper stopped three times in ten minutes: agents run in Mozel until it is started again');
    this.prepareFolder();
    const key = this.unseal();
    const socket = this.socket();
    let connection = await this.reach(socket);
    if (!connection) {
      await this.startKeeper(socket, key);
      const until = Date.now() + LISTEN_WAIT_MS;
      while (!connection && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        connection = await this.reach(socket);
      }
      if (!connection) throw new KeeperError('no-keeper', 'Mozel’s keeper did not start');
    }
    return this.handshake(connection, key);
  }

  /** The keeper's folder: made 0700; one that is a link, or another user's, is refused. */
  private prepareFolder(): void {
    if (!existsSync(this.deps.dir)) mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    try {
      const info = lstatSync(this.deps.dir);
      if (info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 0o077) !== 0) chmodSync(this.deps.dir, 0o700);
    } catch {
      /* said below */
    }
    if (!ownFolder(this.deps.dir)) throw new KeeperError('folder', 'The keeper’s folder is not the user’s own');
  }

  /** The key, unsealed (or made and sealed, the first time). Read only when a keeper is needed. */
  private unseal(): Buffer {
    if (this.key) return this.key;
    if (!this.deps.seal.available()) throw new KeeperError('no-keychain', 'The Keychain cannot seal the keeper’s key here');
    const file = path.join(this.deps.dir, 'key.sealed');
    let key: Buffer | null = null;
    if (existsSync(file)) {
      try {
        const hex = this.deps.seal.decrypt(readFileSync(file));
        if (/^[0-9a-f]{64}$/.test(hex)) key = Buffer.from(hex, 'hex');
      } catch {
        key = null;
      }
      if (!key) throw new KeeperError('key', 'The keeper’s key could not be unsealed');
    } else {
      key = newKey();
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, this.deps.seal.encrypt(key.toString('hex')), { mode: 0o600 });
      renameSync(tmp, file);
    }
    if (key.length !== KEY_BYTES) throw new KeeperError('key', 'The keeper’s key is not whole');
    this.key = key;
    return key;
  }

  private reach(socket: string): Promise<net.Socket | null> {
    return new Promise((resolve) => {
      // Before Mozel connects, the folder is checked as the keeper checks it before it listens.
      if (!ownFolder(path.dirname(socket))) return resolve(null);
      const connection = net.connect(socket);
      connection.once('connect', () => resolve(connection));
      connection.once('error', () => resolve(null));
    });
  }

  private async startKeeper(socket: string, key: Buffer): Promise<void> {
    const program = this.deps.program();
    if (!program || !path.isAbsolute(program.file)) throw new KeeperError('no-program', 'Mozel’s keeper is not in this build');
    if (this.deps.verify && !this.verified) {
      if (!(await this.deps.verify(program.file))) throw new KeeperError('signature', 'Mozel’s keeper is not signed as Mozel is: it is not started');
      this.verified = true;
    }
    const log = path.join(this.deps.dir, 'keeper.log');
    try {
      if (existsSync(log) && statSync(log).size > LOG_MAX_BYTES) renameSync(log, `${log}.1`);
    } catch {
      /* a log too long is no reason not to start */
    }
    const out = openSync(log, 'a', 0o600);
    const notifier = this.deps.notifier();
    const args = [...program.args, '--dir', this.deps.dir, '--socket', socket, '--agents', this.deps.agentsDir, '--version', this.deps.version, ...(notifier ? ['--notifier', notifier] : [])];
    // A small fixed environment: nothing of Mozel's own (no NODE_OPTIONS, no token, no variable of a conversation's).
    const env: Record<string, string> = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...program.env };
    for (const name of ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG']) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    try {
      const child = spawn(program.file, args, { detached: true, stdio: ['ignore', out, out, 'pipe'], env, cwd: this.deps.dir });
      const pipe = child.stdio[3] as NodeJS.WritableStream | null;
      pipe?.on('error', () => undefined);
      pipe?.end(key);
      child.on('error', () => undefined);
      child.unref();
    } finally {
      closeSync(out);
    }
  }

  private handshake(socket: net.Socket, key: Buffer): Promise<Link> {
    return new Promise((resolve, reject) => {
      const reader = new FrameReader();
      const nonce = newNonce();
      let stage: 'hello' | 'ping' | 'ok' = 'hello';
      const link: Link = { socket, next: 0, pending: new Map(), lastHeard: Date.now(), ping: setInterval(() => this.ping(link), PING_MS), unanswered: false };
      link.ping.unref();
      const fail = (code: string, words: string): void => {
        clearInterval(link.ping);
        socket.destroy();
        if (code === 'refused' || code === 'busy') this.deps.said?.(code, words);
        reject(new KeeperError(code, words));
      };
      const timer = setTimeout(() => fail('timeout', 'The keeper did not answer'), 5_000);
      socket.on('data', (chunk: Buffer) => {
        let frames: unknown[];
        try {
          frames = reader.push(chunk);
        } catch {
          return stage === 'ok' ? socket.destroy() : fail('bad-frame', 'The keeper sent what is not a frame');
        }
        for (const frame of frames) {
          const message = fromKeeper(frame);
          if (!message) return stage === 'ok' ? socket.destroy() : fail('bad-message', 'The keeper sent what is not a message');
          link.lastHeard = Date.now();
          if (stage === 'hello') {
            // The keeper proves it holds the key before Mozel proves it does.
            if (message.t !== 'hello' || !sameProof(message.mac, keeperProof(key, nonce, message.nonce))) return fail('refused', 'Mozel’s keeper could not prove it holds Mozel’s key: it is not spoken to');
            const version = message.version;
            const protocol = message.protocol;
            socket.write(encodeFrame({ t: 'auth', mac: mozelProof(key, message.nonce, nonce) }));
            stage = 'ping';
            this.callOn(link, { t: 'ping' }).then(
              () => {
                clearTimeout(timer);
                stage = 'ok';
                this.live = link;
                resolve(link);
                void this.callOn(link, { t: 'config', ...this.config }).catch(() => undefined);
                this.keeperVersion = version;
                this.keeperProtocol = protocol;
                void this.retireIfOld(link, version);
              },
              () => undefined,
            );
            continue;
          }
          if (message.t === 'busy') return fail('busy', 'Another Mozel speaks with this profile’s keeper: this one runs no agent in it');
          this.dispatch(link, message);
        }
      });
      socket.on('error', () => undefined);
      socket.on('close', () => {
        clearTimeout(timer);
        clearInterval(link.ping);
        for (const { reject: refuse, timer: wait } of link.pending.values()) {
          clearTimeout(wait);
          refuse(new KeeperError('closed', 'The connection to the keeper closed'));
        }
        link.pending.clear();
        if (stage !== 'ok') return fail('closed', 'The keeper closed the connection');
        if (this.live === link) this.live = null;
        this.link = null;
        if (this.closing) return;
        this.wentAway();
      });
      socket.write(encodeFrame({ t: 'hello', protocols: [...MOZEL_PROTOCOLS], version: this.deps.version, nonce }));
    });
  }

  /** What the keeper is told about the user's settings (sent again when they change). */
  private config: { notify: KeeperNotify; awake: boolean } = { notify: { asks: true, done: true, failed: true }, awake: false };
  configure(config: { notify: KeeperNotify; awake: boolean }): void {
    this.config = config;
    if (this.live) void this.callOn(this.live, { t: 'config', ...config }).catch(() => undefined);
  }

  private dispatch(link: Link, message: FromKeeper): void {
    if (message.t === 'reply' || message.t === 'error') {
      const waiting = link.pending.get(message.req);
      if (!waiting) return;
      link.pending.delete(message.req);
      clearTimeout(waiting.timer);
      if (message.t === 'reply') waiting.resolve(message.data);
      else waiting.reject(new KeeperError(message.code, message.message));
      return;
    }
    if (message.t === 'hello' || message.t === 'busy') return;
    const listener = this.listeners.get(message.run);
    if (!listener) return;
    if (message.t === 'ev') listener.event(message.n, message.at, message.e);
    else if (message.t === 'exited') listener.exited(message.n, message.said);
    else if (message.t === 'catalog') listener.catalog(message.catalog);
    else if (message.t === 'facts') listener.facts(message.can);
    else listener.caughtUp();
  }

  private ping(link: Link): void {
    void this.callOn(link, { t: 'ping' }).then(
      () => {
        if (link.unanswered) this.deps.said?.('answering', 'Mozel’s keeper answers again');
        link.unanswered = false;
      },
      () => undefined,
    );
    if (!link.unanswered && Date.now() - link.lastHeard > UNANSWERED_MS) {
      link.unanswered = true;
      this.deps.said?.('unresponsive', 'Mozel’s keeper does not answer');
    }
  }

  /** The connection went (the keeper crashed, most likely): each run looks for itself again, after a moment. */
  private wentAway(): void {
    const now = Date.now();
    this.restarts = [...this.restarts.filter((at) => now - at < RESTARTS_WINDOW_MS), now];
    if (this.restarts.length > RESTART_STEPS_MS.length) {
      this.stoppedTrying = true;
      this.deps.said?.('failed', 'Mozel’s keeper stopped three times in ten minutes: it is not started again until Mozel opens again');
    }
    const wait = RESTART_STEPS_MS[Math.min(this.restarts.length - 1, RESTART_STEPS_MS.length - 1)] ?? 1_000;
    const timer = setTimeout(() => {
      for (const listener of [...this.listeners.values()]) listener.lost();
    }, wait);
    timer.unref();
  }
}
