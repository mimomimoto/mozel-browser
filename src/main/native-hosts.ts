// Programs on this computer that extensions speak to (`chrome.runtime.connectNative`, `sendNativeMessage`): a password
// manager's app, a company's device check. As Chrome does it (developer.chrome.com, "Native messaging"): the program's
// maker puts a manifest into Chrome's folder that names the program and the extensions that may start it, and both sides
// send JSON messages with their length in front, over the program's standard input and output.
//
// electron-chrome-extensions brings an implementation that took every chunk read for one whole message and a text's
// length for its bytes (measured): of messages answered in one go only the first arrived, one longer than a
// pipe holds or written in two parts never did, anything but ASCII reached the program broken, a program that is not
// installed was waited for without end, and one asked once ran on until Mozel quit. extension-api.ts sends such
// requests here instead, behind the same guard (extension-guard.ts).
//
// A program is started only for an extension whose manifest asks for `nativeMessaging` and that the program's own
// manifest names; it gets no shell. No Electron here: who asks is an interface.

import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Chrome's bounds: a program's message is at most 1 MiB, one to it at most 64 MiB. */
export const LIMITS = { fromHost: 1024 * 1024, toHost: 64 * 1024 * 1024 } as const;
/** How long a program may take to end by itself once its input is closed. */
const END_MS = 2_000;

/** Chrome's words for what went wrong (`chrome.runtime.lastError.message`); extensions compare them. */
export const WORDS = {
  notFound: 'Specified native messaging host not found.',
  forbidden: 'Access to the specified native messaging host is forbidden.',
  notStarted: 'Failed to start native messaging host.',
  exited: 'Native host has exited.',
  broken: 'Error when communicating with the native messaging host.',
} as const;

class HostError extends Error {}

// ----- messages ------------------------------------------------------------------------------------------

/** A message as it is sent: its length in bytes (32 bits, the machine's order), then the JSON in UTF-8. */
export function frame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message) ?? 'null', 'utf8');
  if (body.length > LIMITS.toHost) throw new HostError(WORDS.broken);
  const head = Buffer.alloc(4);
  if (os.endianness() === 'LE') head.writeUInt32LE(body.length);
  else head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

/** Takes what a program writes, in whatever pieces it arrives, and gives the messages that are whole. */
export class Messages {
  private held: Buffer[] = [];
  private size = 0;

  push(chunk: Buffer): unknown[] {
    this.held.push(chunk);
    this.size += chunk.length;
    const out: unknown[] = [];
    while (this.size >= 4) {
      const all = this.held.length === 1 ? this.held[0]! : Buffer.concat(this.held, this.size);
      this.held = [all];
      const length = os.endianness() === 'LE' ? all.readUInt32LE(0) : all.readUInt32BE(0);
      if (length > LIMITS.fromHost) throw new HostError(WORDS.broken);
      if (all.length < 4 + length) break;
      try {
        out.push(JSON.parse(all.toString('utf8', 4, 4 + length)));
      } catch {
        throw new HostError(WORDS.broken);
      }
      this.held = [all.subarray(4 + length)];
      this.size -= 4 + length;
    }
    return out;
  }
}

// ----- which program ---------------------------------------------------------------------------------------

interface Host {
  program: string;
  /** The extensions it serves, as origins (`chrome-extension://<id>/`). */
  allowed: string[];
}

/** A host's manifest as Chrome accepts one: of this name, on standard input and output, with the program's whole path. */
export function readHost(raw: unknown, name: string, folder: string): Host | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { name: named, type, path: program, allowed_origins: allowed } = raw as Record<string, unknown>;
  if (named !== name || type !== 'stdio' || typeof program !== 'string' || !Array.isArray(allowed)) return null;
  // Only on Windows may the path be relative, to the manifest's folder.
  const whole = path.isAbsolute(program) ? program : process.platform === 'win32' ? path.resolve(folder, program) : null;
  return whole ? { program: whole, allowed: allowed.filter((one): one is string => typeof one === 'string') } : null;
}

const registry = (key: string): Promise<string | null> =>
  new Promise((resolve) => execFile('reg', ['query', key, '/ve'], { windowsHide: true }, (error, stdout) => resolve(error ? null : (/REG_SZ\s+(.+?)\s*$/m.exec(stdout)?.[1] ?? null))));

/** Where a host's manifest may be: Chrome's folders (the computer's, the user's), then the profile's own. */
async function manifests(name: string, profile: string): Promise<string[]> {
  const file = `${name}.json`;
  const own = path.join(profile, 'NativeMessagingHosts', file);
  if (process.platform === 'darwin') return [path.join('/Library/Google/Chrome/NativeMessagingHosts', file), path.join(os.homedir(), 'Library/Application Support/Google/Chrome/NativeMessagingHosts', file), own];
  if (process.platform === 'win32') {
    const keys = ['HKCU', 'HKLM'].map((root) => `${root}\\Software\\Google\\Chrome\\NativeMessagingHosts\\${name}`);
    return [...(await Promise.all(keys.map(registry))).filter((one) => one !== null), own];
  }
  return [path.join('/etc/opt/chrome/native-messaging-hosts', file), path.join(os.homedir(), '.config/google-chrome/NativeMessagingHosts', file), own];
}

async function hostNamed(name: string, profile: string): Promise<Host | null> {
  for (const file of await manifests(name, profile)) {
    try {
      const host = readHost(JSON.parse(await readFile(file, 'utf8')), name, path.dirname(file));
      if (host) return host;
    } catch {
      // Not there, or not JSON: the next place.
    }
  }
  return null;
}

// ----- a program that runs -----------------------------------------------------------------------------------

/** One running program: messages both ways until either side ends it. */
class Program {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly messages = new Messages();
  private over = false;
  private readonly heard: (message: unknown) => void;
  /** Told once, when the program or the conversation is over: why, or null when this side ended it. */
  private readonly ended: (why: string | null) => void;
  /** Told when its process is no more: at the latest END_MS after `ended`, or at once when none was started. */
  private readonly gone: () => void;

  constructor(heard: (message: unknown) => void, ended: (why: string | null) => void, gone: () => void) {
    this.heard = heard;
    this.ended = ended;
    this.gone = gone;
  }

  start(program: string, origin: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.over) return reject(new HostError(WORDS.exited));
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(program, [origin], { cwd: path.dirname(program), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch {
        this.end(WORDS.notStarted);
        return reject(new HostError(WORDS.notStarted));
      }
      this.child = child;
      child.once('spawn', resolve);
      child.once('error', () => {
        reject(new HostError(WORDS.notStarted));
        this.end(WORDS.notStarted);
      });
      child.stdout.on('data', (chunk: Buffer) => {
        try {
          for (const message of this.messages.push(chunk)) if (!this.over) this.heard(message);
        } catch {
          this.end(WORDS.broken);
        }
      });
      // What it says on the side is for its maker's logs; read so that it never waits to be.
      child.stderr.resume();
      // Its input closed under a message: that it ended is said by `close`.
      child.stdin.on('error', () => undefined);
      // `close`, not `exit`: what it wrote last is read before it counts as gone.
      child.once('close', () => {
        this.end(WORDS.exited);
        this.gone();
      });
    });
  }

  send(message: unknown): void {
    if (this.over || !this.child) return;
    let data: Buffer;
    try {
      data = frame(message);
    } catch {
      return this.end(WORDS.broken);
    }
    this.child.stdin.write(data);
  }

  /** Closes its input, by which a program knows that it is no longer wanted; one that stays is ended. */
  end(why: string | null = null): void {
    if (this.over) return;
    this.over = true;
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), END_MS);
      timer.unref();
      child.once('close', () => clearTimeout(timer));
    } else this.gone();
    this.ended(why);
  }

  /** At once, as Mozel quits. */
  kill(): void {
    this.child?.kill();
  }
}

// ----- who asks ------------------------------------------------------------------------------------------------

/** The extension's page or service worker that opened a connection. */
export interface Asker {
  /** Sends it something on a channel. */
  send(channel: string, ...args: unknown[]): void;
  /** What it sends on a channel; returns how to stop listening. */
  on(channel: string, listener: (message: unknown) => void): () => void;
  /** Told once when it goes (its page left, its worker stopped); returns how to stop listening. */
  onGone(listener: () => void): () => void;
  /** Keeps it from being stopped as idle while a connection is open, as in Chrome; returns how to let it go. */
  hold(): () => void;
}

const CONNECTION = /^[A-Za-z0-9-]{1,64}$/;

export class NativeHosts {
  private readonly connections = new Map<string, Program>();
  /** Every program whose process may still be there, those let go a moment ago too. */
  private readonly running = new Set<Program>();
  private readonly profile: () => string;

  /** `profile`: Mozel's own folder, where a host may be registered for Mozel alone. */
  constructor(profile: () => string) {
    this.profile = profile;
  }

  /**
   * chrome.runtime.connectNative: messages pass on `crx-native-msg-<connection>` until either side ends it, and the
   * extension hears why on `…-disconnect` (the channels of electron-chrome-extensions' preload).
   */
  async connect(asker: Asker, extensionId: string, connection: unknown, name: string): Promise<void> {
    if (typeof connection !== 'string' || !CONNECTION.test(connection)) return;
    const key = `${extensionId} ${connection}`;
    if (this.connections.has(key)) return;
    const channel = `crx-native-msg-${connection}`;
    const undo: Array<() => void> = [];
    const program = new Program(
      (message) => asker.send(channel, message),
      (why) => {
        this.connections.delete(key);
        for (const one of undo.splice(0)) one();
        asker.send(`${channel}-disconnect`, why);
      },
      () => this.running.delete(program),
    );
    this.connections.set(key, program);
    this.running.add(program);
    // What it sends while the program is looked for and started is kept, in order.
    const early: unknown[] = [];
    let ready = false;
    undo.push(asker.on(channel, (message) => (ready ? program.send(message) : early.push(message))));
    undo.push(asker.onGone(() => program.end()));
    undo.push(asker.hold());
    try {
      await this.launch(program, extensionId, name);
      ready = true;
      for (const message of early.splice(0)) program.send(message);
    } catch (error) {
      program.end(error instanceof HostError ? error.message : WORDS.notStarted);
    }
  }

  /** The extension closed the connection. */
  disconnect(extensionId: string, connection: unknown): void {
    if (typeof connection === 'string') this.connections.get(`${extensionId} ${connection}`)?.end();
  }

  /** chrome.runtime.sendNativeMessage: a program of its own for one message; its first answer, and it is let go. */
  async once(extensionId: string, name: string, message: unknown): Promise<unknown> {
    let settle: (answer: { value: unknown } | { why: string }) => void = () => undefined;
    const answered = new Promise<{ value: unknown } | { why: string }>((resolve) => (settle = resolve));
    const program = new Program(
      (value) => {
        settle({ value });
        program.end();
      },
      (why) => settle({ why: why ?? WORDS.exited }),
      () => this.running.delete(program),
    );
    this.running.add(program);
    try {
      await this.launch(program, extensionId, name);
      program.send(message);
    } catch (error) {
      program.end(error instanceof HostError ? error.message : WORDS.notStarted);
    }
    const answer = await answered;
    if ('why' in answer) throw new HostError(answer.why);
    return answer.value;
  }

  /** Mozel quits: no program is left behind. */
  stop(): void {
    for (const program of this.running) program.kill();
  }

  private async launch(program: Program, extensionId: string, name: string): Promise<void> {
    const host = await hostNamed(name, this.profile());
    if (!host) throw new HostError(WORDS.notFound);
    const origin = `chrome-extension://${extensionId}/`;
    if (!host.allowed.includes(origin)) throw new HostError(WORDS.forbidden);
    const there = await stat(host.program).then(
      (file) => file.isFile(),
      () => false,
    );
    if (!there) throw new HostError(WORDS.notFound);
    await program.start(host.program, origin);
  }
}
