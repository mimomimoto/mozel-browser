// One socket to T3 Code's server (docs/decisions/0014-t3-code.md): requests, the streams they open, and the frames that
// keep it alive. Effect RPC as JSON text frames, as recorded from T3 Code 0.1.11 (tests/fixtures/t3/): a `Request`
// answered by `Chunk`s (each acknowledged with an `Ack`) and one `Exit`; a `Ping` answered by a `Pong`. Nothing here
// knows what a thread is (main/t3/link.ts does).

import { readFrames, requestFrame, type T3Exit, type T3Out } from '../../shared/t3-wire.ts';

import type { SocketLike, SocketMaker } from '../host-kit/socket.ts';
// Every host's, from the host kit (docs/decisions/0016-host-kit.md); re-exported here.
export type { SocketMaker } from '../host-kit/socket.ts';

export class T3CallError extends Error {
  override readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.cause = cause;
  }
}

interface Waiting {
  resolve: (exit: T3Exit) => void;
  onValues: ((values: unknown[]) => void) | null;
  timer: NodeJS.Timeout | null;
}

/** How often Mozel says it is there; a socket that has said nothing for three of these is taken for lost (a Mac that slept). */
const PING_MS = 15_000;
const LOST_AFTER_MS = 45_000;

export class T3Socket {
  private readonly socket: SocketLike;
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 1;
  private rest = '';
  private heard = Date.now();
  private pinger: NodeJS.Timeout | null = null;
  private closed = false;
  /** Calls under way that carry a value the user gave for the agent (a secret): while any is, a defect is logged without its words. */
  private quiet = 0;
  private readonly onClose: (why: string) => void;

  constructor(url: string, make: SocketMaker, onClose: (why: string) => void) {
    this.onClose = onClose;
    this.socket = make(url);
    this.socket.addEventListener('message', (event) => this.heardFrame(event.data));
    this.socket.addEventListener('close', (event) => this.ended(`closed (${event.code ?? 0}${event.reason ? ` ${event.reason}` : ''})`));
    this.socket.addEventListener('error', () => this.ended('error'));
  }

  /** Resolves when the socket is open; rejects when it closes first (a refused upgrade, a server that went). */
  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.socket.readyState === 1) return resolve();
      let done = false;
      this.socket.addEventListener('open', () => {
        if (done) return;
        done = true;
        this.heard = Date.now();
        this.pinger = setInterval(() => this.tick(), PING_MS);
        this.pinger.unref?.();
        resolve();
      });
      const fail = (): void => {
        if (done) return;
        done = true;
        reject(new Error('The socket closed before it opened'));
      };
      this.socket.addEventListener('close', fail);
      this.socket.addEventListener('error', fail);
    });
  }

  get open(): boolean {
    return !this.closed && this.socket.readyState === 1;
  }

  /**
   * A request that answers once. `secret`: its payload holds a value the user gave (a secret card's answer): while it is
   * under way, a defect the server reports is logged without its words, which might quote the request.
   */
  call(tag: string, payload: unknown, timeoutMs = 60_000, secret = false): Promise<unknown> {
    if (!secret) return this.callOnce(tag, payload, timeoutMs);
    this.quiet += 1;
    return this.callOnce(tag, payload, timeoutMs).finally(() => {
      this.quiet -= 1;
    });
  }

  private callOnce(tag: string, payload: unknown, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.open) return reject(new T3CallError('Not connected to T3 Code', null));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new T3CallError('T3 Code did not answer in time', null));
      }, timeoutMs);
      timer.unref?.();
      this.waiting.set(id, {
        timer,
        onValues: null,
        resolve: (exit) => (exit.ok ? resolve(exit.value) : reject(new T3CallError(exit.error, exit.cause))),
      });
      this.write(requestFrame(id, tag, payload));
    });
  }

  /** A request that streams: `onValues` with each chunk's values, until it ends (`ended`) or is stopped. */
  stream(tag: string, payload: unknown, onValues: (values: unknown[]) => void): { stop: () => void; ended: Promise<T3Exit> } {
    const id = this.nextId++;
    let settle: (exit: T3Exit) => void = () => undefined;
    const ended = new Promise<T3Exit>((resolve) => {
      settle = resolve;
    });
    if (!this.open) {
      settle({ ok: false, error: 'Not connected to T3 Code', cause: null });
      return { stop: () => undefined, ended };
    }
    this.waiting.set(id, { timer: null, onValues, resolve: settle });
    this.write(requestFrame(id, tag, payload));
    return {
      stop: () => {
        if (!this.waiting.has(id)) return;
        this.waiting.delete(id);
        if (this.open) this.write({ _tag: 'Interrupt', requestId: id });
        settle({ ok: false, error: 'Stopped', cause: null });
      },
      ended,
    };
  }

  close(): void {
    this.ended('closed by Mozel');
    try {
      this.socket.close(1000, 'Mozel');
    } catch {
      /* already gone */
    }
  }

  private write(frame: T3Out): void {
    try {
      this.socket.send(JSON.stringify(frame));
    } catch {
      this.ended('send failed');
    }
  }

  private tick(): void {
    if (!this.open) return;
    if (Date.now() - this.heard > LOST_AFTER_MS) {
      this.close();
      return;
    }
    this.write({ _tag: 'Ping' });
  }

  private heardFrame(data: unknown): void {
    this.heard = Date.now();
    const text = typeof data === 'string' ? data : data instanceof ArrayBuffer ? Buffer.from(data).toString('utf8') : Buffer.isBuffer(data) ? data.toString('utf8') : '';
    if (text === '') return;
    const read = readFrames(this.rest, text);
    this.rest = read.rest;
    for (const frame of read.frames) {
      if (frame.kind === 'ping') this.write({ _tag: 'Pong' });
      else if (frame.kind === 'chunk') {
        // Every chunk is acknowledged, or the server holds the stream back (its back-pressure).
        this.write({ _tag: 'Ack', requestId: frame.requestId });
        this.waiting.get(frame.requestId)?.onValues?.(frame.values);
      } else if (frame.kind === 'exit') {
        const waiting = this.waiting.get(frame.requestId);
        if (!waiting) continue;
        this.waiting.delete(frame.requestId);
        if (waiting.timer) clearTimeout(waiting.timer);
        waiting.resolve(frame.exit);
      } else if (frame.kind === 'defect') {
        if (this.quiet > 0) console.warn('[t3] the server reported a defect (its words are not logged while a secret is being answered)');
        else console.warn('[t3] the server reported a defect:', frame.text);
      }
    }
  }

  private ended(why: string): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pinger) clearInterval(this.pinger);
    this.pinger = null;
    for (const [id, waiting] of this.waiting) {
      if (waiting.timer) clearTimeout(waiting.timer);
      waiting.resolve({ ok: false, error: 'The connection to T3 Code was lost', cause: null });
      this.waiting.delete(id);
    }
    this.onClose(why);
  }
}
