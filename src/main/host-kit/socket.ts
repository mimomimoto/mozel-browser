// The socket every host's client speaks over (docs/decisions/0016-host-kit.md, the host kit): the socket's events wired,
// a text frame decoded, the table of calls waiting for their answers (each with its timeout), liveness as a policy, and
// one end that rejects every waiting call and says why. What a frame means, the hello or handshake, and when the socket
// counts as open are each host's (its client extends `KitSocket`).

/** The socket as Electron's main process has it (the global WebSocket), or a stand-in in a test. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void;
}
export type SocketMaker = (url: string) => SocketLike;

/** A call waiting for its answer; a host adds what it needs to tell its answer (`W`). */
export type KitWaiting<W> = W & {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | null;
};

/**
 * How a socket is known to be alive. `ping`: a frame written every `everyMs`, and the socket closed once nothing was heard
 * for `lostAfterMs`. `probe`: a question asked when nothing was heard for `afterMs`, and the socket closed after
 * `misses` unanswered in a row (Orca).
 */
export type Liveness = { ping: () => string; everyMs: number; lostAfterMs: number } | { probe: () => Promise<unknown>; afterMs: number; misses: number };

export abstract class KitSocket<W = object> {
  protected readonly socket: SocketLike;
  protected readonly waiting = new Map<string, KitWaiting<W>>();
  /** When a frame last came (any frame: an answer, a push, a pong). */
  protected heard = Date.now();
  protected closed = false;
  private keeper: NodeJS.Timeout | null = null;
  private missed = 0;
  private readonly onClose: (why: string) => void;

  constructor(url: string, make: SocketMaker, onClose: (why: string) => void) {
    this.onClose = onClose;
    this.socket = make(url);
    this.socket.addEventListener('message', (event) => this.received(event.data));
    this.socket.addEventListener('close', (event) => this.ended(`closed (${event.code ?? 0}${event.reason ? ` ${event.reason}` : ''})`));
    this.socket.addEventListener('error', () => this.ended('error'));
  }

  /** Whether calls can be made now (the host's: its hello or handshake done, the socket open). */
  abstract get open(): boolean;
  /** One text frame, as it came. */
  protected abstract heardText(text: string): void;
  /** The error every waiting call is rejected with when the socket ends. */
  protected abstract lostError(): Error;
  /** What the host ends of its own when the socket ends (a hello or handshake still waiting), before the calls are rejected. */
  protected onEnded(_why: string): void {
    /* nothing by default */
  }

  /** Liveness begins (once the host's hello or handshake is done). */
  protected keepAlive(policy: Liveness): void {
    if (this.keeper || this.closed) return;
    if ('ping' in policy) {
      this.keeper = setInterval(() => {
        if (this.closed) return;
        if (Date.now() - this.heard > policy.lostAfterMs) return this.close();
        this.write(policy.ping());
      }, policy.everyMs);
    } else {
      this.keeper = setInterval(() => {
        if (!this.open || Date.now() - this.heard < policy.afterMs) return;
        policy.probe().then(
          () => {
            this.missed = 0;
          },
          () => {
            this.missed += 1;
            if (this.missed >= policy.misses) this.close();
          },
        );
      }, policy.afterMs / 2);
    }
    this.keeper.unref?.();
  }

  /** A call waits under `id` until the host settles it, or until `timeoutMs` (then rejected with `timeout()`); null: no timeout. */
  protected wait<T>(id: string, extra: W, resolve: (value: T) => void, reject: (error: Error) => void, timeoutMs: number | null, timeout: () => Error): void {
    const timer =
      timeoutMs === null
        ? null
        : setTimeout(() => {
            this.waiting.delete(id);
            reject(timeout());
          }, timeoutMs);
    timer?.unref?.();
    this.waiting.set(id, { ...extra, resolve, reject, timer });
  }

  /** The call under `id` is no longer waited for (its answer came); it is returned for the host to settle. */
  protected take(id: string): KitWaiting<W> | undefined {
    const waiting = this.waiting.get(id);
    if (!waiting) return undefined;
    this.waiting.delete(id);
    if (waiting.timer) clearTimeout(waiting.timer);
    return waiting;
  }

  close(): void {
    this.ended('closed by Mozel');
    try {
      this.socket.close(1000, 'Mozel');
    } catch {
      /* already gone */
    }
  }

  protected write(text: string): void {
    try {
      this.socket.send(text);
    } catch {
      this.ended('send failed');
    }
  }

  private received(data: unknown): void {
    this.heard = Date.now();
    const text = typeof data === 'string' ? data : data instanceof ArrayBuffer ? Buffer.from(data).toString('utf8') : Buffer.isBuffer(data) ? data.toString('utf8') : '';
    if (text === '') return;
    this.heardText(text);
  }

  protected ended(why: string): void {
    if (this.closed) return;
    this.closed = true;
    if (this.keeper) clearInterval(this.keeper);
    this.keeper = null;
    this.onEnded(why);
    for (const [id, waiting] of this.waiting) {
      if (waiting.timer) clearTimeout(waiting.timer);
      waiting.reject(this.lostError());
      this.waiting.delete(id);
    }
    this.onClose(why);
  }
}
