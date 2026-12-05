// One paired socket to Orca (docs/SECURITY.md "The link to Orca"): the WebSocket Orca's own
// runtime listens on at 127.0.0.1, sealed end to end after a handshake (main/orca/e2ee.ts), carrying Orca's RPC: a request
// `{id, method, params}` answered by `{id, ok, result}` or `{id, ok: false, error}`, a streaming method answered by frames
// `{id, ok, result, streaming: true}` until one says `{type: 'end'}`. Nothing here knows what a chat is (main/orca/link.ts does).

import { appendFileSync } from 'node:fs';
import { authText, ClientHandshake, HANDSHAKE_DEADLINE_MS, readAuthReply, type SealedChannel } from './e2ee.ts';
import type { SocketLike, SocketMaker } from '../host-kit/socket.ts';
import { ORCA_CLIENT_CAPABILITIES } from '../../shared/orca-wire.ts';

export type { SocketLike, SocketMaker };

export class OrcaCallError extends Error {
  readonly code: string;
  readonly data: unknown;
  constructor(code: string, message: string, data: unknown = null) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

interface Waiting {
  onEvent: ((event: unknown) => void) | null;
  resolve: (result: unknown) => void;
  reject: (error: OrcaCallError) => void;
  timer: NodeJS.Timeout | null;
}

/**
 * A recording of the frames inside the sealed channel, for a test against the real Orca (`MOZEL_ORCA_FRAMES=<file>`): one
 * JSON line per frame each way, the device token masked. Never on unless the environment names the file.
 */
const FRAMES_FILE = process.env['MOZEL_ORCA_FRAMES'] ?? '';
/** Only the frames that hold these words (`MOZEL_ORCA_FRAMES_ONLY`): a test's own chat, not the rest of the user's Orca. */
const FRAMES_ONLY = process.env['MOZEL_ORCA_FRAMES_ONLY'] ?? '';
function record(dir: 'in' | 'out', text: string): void {
  if (FRAMES_FILE === '') return;
  if (FRAMES_ONLY !== '' && !text.includes(FRAMES_ONLY)) return;
  try {
    const masked = text.replace(/"deviceToken":"[0-9a-f]+"/g, '"deviceToken":"<masked>"');
    appendFileSync(FRAMES_FILE, `${JSON.stringify({ t: new Date().toISOString(), dir, data: masked })}\n`);
  } catch {
    /* a recording that cannot be written is no recording */
  }
}

/** Mozel asks Orca whether it is there after this long without a word; three unanswered asks and the socket is taken for lost. */
const PROBE_AFTER_MS = 20_000;
const PROBE_TIMEOUT_MS = 8_000;
const PROBES_LOST = 3;

export class OrcaSocket {
  private readonly socket: SocketLike;
  private readonly handshake: ClientHandshake;
  private readonly deviceToken: string;
  private channel: SealedChannel | null = null;
  private authenticated = false;
  private readonly waiting = new Map<string, Waiting>();
  private nextId = 1;
  private closed = false;
  private heard = Date.now();
  private prober: NodeJS.Timeout | null = null;
  private missed = 0;
  private readonly onClose: (why: string) => void;
  private settleOpen: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private handshakeTimer: NodeJS.Timeout | null = null;

  constructor(endpoint: string, hostPublicKeyB64: string, deviceToken: string, make: SocketMaker, onClose: (why: string) => void) {
    this.onClose = onClose;
    this.deviceToken = deviceToken;
    this.handshake = new ClientHandshake(hostPublicKeyB64);
    this.socket = make(endpoint);
    this.socket.addEventListener('message', (event) => this.heardFrame(event.data));
    this.socket.addEventListener('close', (event) => this.ended(`closed (${event.code ?? 0}${event.reason ? ` ${event.reason}` : ''})`));
    this.socket.addEventListener('error', () => this.ended('error'));
  }

  /** Resolves once the socket is open and sealed and Orca has taken the device token; rejects when it closes or refuses first. */
  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.authenticated) return resolve();
      this.settleOpen = { resolve, reject };
      const begin = (): void => {
        this.heard = Date.now();
        this.handshakeTimer = setTimeout(() => this.failOpen(new OrcaCallError('handshake_timeout', 'Orca did not finish the handshake in time')), HANDSHAKE_DEADLINE_MS);
        this.handshakeTimer.unref?.();
        this.write(this.handshake.helloText());
      };
      if (this.socket.readyState === 1) begin();
      else this.socket.addEventListener('open', begin);
    });
  }

  private failOpen(error: Error): void {
    const settle = this.settleOpen;
    this.settleOpen = null;
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
    settle?.reject(error);
    this.close();
  }

  get open(): boolean {
    return !this.closed && this.authenticated && this.socket.readyState === 1;
  }

  /** One request, answered once. A refusal of Orca's is thrown with its code. */
  call(method: string, params?: unknown, timeoutMs = 60_000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.open) return reject(new OrcaCallError('not_connected', 'Not connected to Orca'));
      const id = `mozel-${this.nextId++}-${Date.now()}`;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new OrcaCallError('timeout', 'Orca did not answer in time'));
      }, timeoutMs);
      timer.unref?.();
      this.waiting.set(id, { onEvent: null, resolve, reject, timer });
      this.send({ id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  /**
   * A streaming request: `onEvent` with each frame's result until Orca says `end` or the stream is stopped. `unsubscribe`
   * names the request that releases it on Orca's side (its `*.unsubscribe`, given the request's id).
   */
  stream(method: string, params: unknown, onEvent: (event: unknown) => void, unsubscribe?: (requestId: string) => { method: string; params: unknown }): { id: string; stop: () => void; ended: Promise<{ ok: boolean; error: string | null }> } {
    const id = `mozel-${this.nextId++}-${Date.now()}`;
    let settle: (exit: { ok: boolean; error: string | null }) => void = () => undefined;
    const ended = new Promise<{ ok: boolean; error: string | null }>((resolve) => {
      settle = resolve;
    });
    if (!this.open) {
      settle({ ok: false, error: 'Not connected to Orca' });
      return { id, stop: () => undefined, ended };
    }
    this.waiting.set(id, { onEvent, resolve: () => settle({ ok: true, error: null }), reject: (error) => settle({ ok: false, error: error.message }), timer: null });
    this.send({ id, method, ...(params === undefined ? {} : { params }) });
    return {
      id,
      stop: () => {
        if (!this.waiting.has(id)) return;
        this.waiting.delete(id);
        const release = unsubscribe?.(id);
        if (release && this.open) void this.call(release.method, release.params, 10_000).catch(() => undefined);
        settle({ ok: false, error: 'Stopped' });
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

  private send(frame: Record<string, unknown>): void {
    if (!this.channel) return this.ended('not sealed');
    const text = JSON.stringify(frame);
    record('out', text);
    this.write(this.channel.sealText(text));
  }

  private write(text: string): void {
    try {
      this.socket.send(text);
    } catch {
      this.ended('send failed');
    }
  }

  private probe(): void {
    if (!this.open) return;
    if (Date.now() - this.heard < PROBE_AFTER_MS) return;
    this.call('status.get', { probe: true }, PROBE_TIMEOUT_MS)
      .then(() => {
        this.missed = 0;
      })
      .catch(() => {
        this.missed += 1;
        if (this.missed >= PROBES_LOST) this.close();
      });
  }

  private heardFrame(data: unknown): void {
    this.heard = Date.now();
    const text = typeof data === 'string' ? data : data instanceof ArrayBuffer ? Buffer.from(data).toString('utf8') : Buffer.isBuffer(data) ? data.toString('utf8') : '';
    if (text === '') return;
    if (!this.channel) {
      // The ready, in the clear: Orca's key must be the pinned one.
      const channel = this.handshake.acceptReady(text);
      if (!channel) return this.failOpen(new OrcaCallError('bad_ready', 'Orca’s answer was not the handshake Mozel expects, or its key is not the one paired: pair again from Orca'));
      this.channel = channel;
      this.write(authText(channel, this.deviceToken, ORCA_CLIENT_CAPABILITIES));
      return;
    }
    const plain = this.channel.openText(text);
    if (plain !== null) record('in', plain);
    if (plain === null) {
      // A frame that is not the next one of Orca's: the session is out of step and cannot be trusted further.
      if (!this.authenticated) return this.failOpen(new OrcaCallError('bad_frame', 'Orca sent a frame Mozel could not open'));
      console.warn('[orca] a frame could not be opened: the socket is closed');
      return this.close();
    }
    if (!this.authenticated) {
      const reply = readAuthReply(plain, this.channel);
      if (!reply.ok) return this.failOpen(new OrcaCallError(reply.code, reply.code === 'unauthorized' || reply.code === 'device_revoked' ? 'Orca no longer knows Mozel: pair again with a new link from Orca' : `Orca refused the handshake (${reply.code})`));
      this.authenticated = true;
      if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
      this.prober = setInterval(() => this.probe(), PROBE_AFTER_MS / 2);
      this.prober.unref?.();
      const settle = this.settleOpen;
      this.settleOpen = null;
      settle?.resolve();
      return;
    }
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(plain) as Record<string, unknown>;
    } catch {
      return;
    }
    if (frame['_keepalive'] === true) return;
    const id = typeof frame['id'] === 'string' ? frame['id'] : '';
    const waiting = this.waiting.get(id);
    if (!waiting) return;
    if (frame['ok'] === true && frame['streaming'] === true && waiting.onEvent) {
      const result = frame['result'];
      waiting.onEvent(result);
      if (result && typeof result === 'object' && (result as Record<string, unknown>)['type'] === 'end') {
        this.waiting.delete(id);
        waiting.resolve(result);
      }
      return;
    }
    this.waiting.delete(id);
    if (waiting.timer) clearTimeout(waiting.timer);
    if (frame['ok'] === true) waiting.resolve(frame['result']);
    else {
      const error = frame['error'] && typeof frame['error'] === 'object' ? (frame['error'] as Record<string, unknown>) : {};
      waiting.reject(new OrcaCallError(typeof error['code'] === 'string' ? error['code'] : 'error', typeof error['message'] === 'string' ? error['message'] : 'Orca refused it', error['data'] ?? null));
    }
  }

  private ended(why: string): void {
    if (this.closed) return;
    this.closed = true;
    if (this.prober) clearInterval(this.prober);
    this.prober = null;
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
    const settle = this.settleOpen;
    this.settleOpen = null;
    settle?.reject(new OrcaCallError('closed', `The socket closed before Orca took Mozel in (${why})`));
    for (const [id, waiting] of this.waiting) {
      if (waiting.timer) clearTimeout(waiting.timer);
      waiting.reject(new OrcaCallError('lost', 'The connection to Orca was lost'));
      this.waiting.delete(id);
    }
    this.onClose(why);
  }
}
