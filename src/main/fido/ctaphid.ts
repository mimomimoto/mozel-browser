// CTAPHID: how CTAP messages travel over a USB HID security key (CTAP 2.1, "USB Human Interface Device"), above an
// abstract transport of 64-byte reports. Mozel's chrome page opens the key through WebHID and relays raw reports;
// this side frames requests into an initialisation packet and continuation packets, reassembles the key's answer, and
// keeps to the protocol's rules for a channel:
//
// - A channel is asked for once with INIT on the broadcast channel and an 8-byte random nonce; only the answer that
//   echoes the nonce is taken (other applications' INITs are answered on the same broadcast channel).
// - Reports for other channels are ignored, as are continuation packets with no message begun.
// - While the key works it sends KEEPALIVE: the status (processing, or waiting for a touch) is passed on when it
//   changes, so the page can say "Touch your security key", and every report from the key restarts the silence timer.
// - An abort sends CANCEL and waits a moment for the key's answer to the cancelled request, so that answer is never
//   taken for the next one; a request abandoned before it was fully sent makes the next one re-synchronise the channel
//   (INIT on the channel itself) first.
// - ERR_CHANNEL_BUSY (another application's transaction, Chromium's own among them) is retried after a short pause, as
//   the spec asks, for the channel itself as for a request: another program may be waiting for a touch. A key that says
//   nothing to INIT is asked again too: one that was just plugged in is not listening yet.
// - A key that is unplugged (the transport's `gone`) ends what is under way at once.
//
// No Electron here: the transport is an interface. Pure but for timers and `node:crypto`'s random nonce.

import { randomBytes } from 'node:crypto';

/** One HID report, exactly REPORT_SIZE bytes, without a report-id byte. */
export interface HidTransport {
  send(report: Uint8Array): Promise<void>;
  /** Subscribes to the key's reports; returns the function that unsubscribes. */
  onReport(listener: (report: Uint8Array) => void): () => void;
  /** Aborted when the key is unplugged, where the transport can tell. */
  readonly gone?: AbortSignal;
}

/** What CTAP needs of any transport: one message in, one answer out. */
export interface CtapDevice {
  /** CTAP2: a command byte and its parameters in CBOR. */
  cbor(payload: Uint8Array, options?: TransactionOptions): Promise<Uint8Array>;
  /** The older way (U2F): an APDU, answered with its status word at the end (fido/u2f.ts). */
  msg(payload: Uint8Array, options?: TransactionOptions): Promise<Uint8Array>;
}

export interface TransactionOptions {
  signal?: AbortSignal;
  /** The key's KEEPALIVE status (KeepaliveStatus), each time it changes within one request. */
  onKeepalive?: (status: number) => void;
  /** Another application has held the key for a while already: told once in a request, which goes on waiting for it. */
  onBusy?: () => void;
}

export const REPORT_SIZE = 64;
export const BROADCAST_CID = 0xffffffff;
const INIT_DATA = REPORT_SIZE - 7;
const CONT_DATA = REPORT_SIZE - 5;
/** 64 - 7 + 128 * (64 - 5): one initialisation packet and at most 128 continuation packets. */
export const MAX_PAYLOAD = INIT_DATA + 128 * CONT_DATA;

export const Cmd = { PING: 0x01, MSG: 0x03, LOCK: 0x04, INIT: 0x06, WINK: 0x08, CBOR: 0x10, CANCEL: 0x11, KEEPALIVE: 0x3b, ERROR: 0x3f } as const;
export const KeepaliveStatus = { PROCESSING: 1, UP_NEEDED: 2 } as const;

/** CTAPHID_ERROR codes. */
export const HidErrorCode = { INVALID_CMD: 0x01, INVALID_PAR: 0x02, INVALID_LEN: 0x03, INVALID_SEQ: 0x04, MSG_TIMEOUT: 0x05, CHANNEL_BUSY: 0x06, LOCK_REQUIRED: 0x0a, INVALID_CHANNEL: 0x0b, OTHER: 0x7f } as const;
const HID_ERROR_NAMES = new Map<number, string>(Object.entries(HidErrorCode).map(([name, code]) => [code, `ERR_${name}`]));

type HidErrorKind =
  /** The key answered CTAPHID_ERROR (`code`). */
  | 'device'
  /** The key said something the protocol does not allow (wrong sequence, wrong command, too long). */
  | 'protocol'
  /** The key fell silent for longer than the silence timeout. */
  | 'timeout'
  /** The caller's signal ended the request. */
  | 'aborted'
  /** A report could not be sent (the key was unplugged, or the page that relays it went away). */
  | 'transport';

export class HidError extends Error {
  /** The channel may hold half a message (an abort while sending, a key that went quiet): re-synchronise it first. */
  resync = false;
  readonly kind: HidErrorKind;
  /** The CTAPHID_ERROR code, for kind 'device'. */
  readonly code: number | null;

  constructor(kind: HidErrorKind, message: string, code: number | null = null) {
    super(message);
    this.name = 'HidError';
    this.kind = kind;
    this.code = code;
  }
}

interface HidDeviceInfo {
  /** CTAPHID protocol version (2 for every key this speaks to). */
  protocol: number;
  version: [major: number, minor: number, build: number];
  capabilities: number;
}

interface HidOptions {
  /** How long the key may say nothing at all (a key that works sends KEEPALIVE at least every 100 ms). */
  idleTimeoutMs?: number;
  /** How long an aborted request waits for the key's answer to CANCEL before the channel is re-synchronised. */
  cancelWaitMs?: number;
  /** How long a request is sent again while another application holds the key (it may wait for a touch: 30 s are usual). */
  busyWaitMs?: number;
}

type OpenOptions = HidOptions & Pick<TransactionOptions, 'signal' | 'onBusy'>;

const DEFAULTS: Required<HidOptions> = { idleTimeoutMs: 5_000, cancelWaitMs: 1_000, busyWaitMs: 35_000 };
const BUSY_PAUSE_MS = 100;
/** How long another application may hold the key before the user hears of it. */
const BUSY_SAID_MS = 500;
/** How long one INIT waits for its answer before another is sent (a key that is ready answers within a few milliseconds). */
const INIT_WAIT_MS = 400;
/** Another application's request is under way on the key. (Some keys say so to the first word, some to the next.) */
export const isBusy = (err: unknown): boolean => err instanceof HidError && err.code === HidErrorCode.CHANNEL_BUSY;

/** Tells `onBusy` once, when the key has been busy for a while. */
function busyTeller(onBusy: (() => void) | undefined): () => void {
  const from = Date.now();
  let told = false;
  return () => {
    if (told || Date.now() - from < BUSY_SAID_MS) return;
    told = true;
    onBusy?.();
  };
}

const readU32 = (bytes: Uint8Array, at: number): number => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
const writeU32 = (bytes: Uint8Array, at: number, value: number): void => {
  bytes[at] = (value >>> 24) & 0xff;
  bytes[at + 1] = (value >>> 16) & 0xff;
  bytes[at + 2] = (value >>> 8) & 0xff;
  bytes[at + 3] = value & 0xff;
};

/** The reports that carry `payload` as one message (bytes past the payload are zero, as the spec asks). */
export function framePackets(channel: number, command: number, payload: Uint8Array): Uint8Array[] {
  if (payload.length > MAX_PAYLOAD) throw new HidError('protocol', `a message of ${payload.length} bytes does not fit CTAPHID`);
  const first = new Uint8Array(REPORT_SIZE);
  writeU32(first, 0, channel);
  first[4] = 0x80 | (command & 0x7f);
  first[5] = (payload.length >> 8) & 0xff;
  first[6] = payload.length & 0xff;
  first.set(payload.subarray(0, INIT_DATA), 7);
  const packets = [first];
  for (let at = INIT_DATA, seq = 0; at < payload.length; at += CONT_DATA, seq += 1) {
    const packet = new Uint8Array(REPORT_SIZE);
    writeU32(packet, 0, channel);
    packet[4] = seq;
    packet.set(payload.subarray(at, at + CONT_DATA), 5);
    packets.push(packet);
  }
  return packets;
}

const abortError = (): HidError => new HidError('aborted', 'the request was cancelled');

/** A moment's wait that the caller's signal ends. */
export const pause = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

interface ExchangeOptions extends TransactionOptions {
  idleTimeoutMs: number;
  cancelWaitMs: number;
  /**
   * For INIT: an answer this refuses (another application's nonce) is passed over, and the wait goes on, as is any
   * other command (a late answer to a request the INIT abandons).
   */
  accept?: (payload: Uint8Array) => boolean;
  /** Whether an abort after the request was sent is told to the key with CANCEL (CBOR requests). */
  cancellable: boolean;
}

interface ExchangeResult {
  payload: Uint8Array;
}

/** One request and its answer on `channel`. Rejects with HidError (`resync` set when the channel needs it). */
function exchange(transport: HidTransport, channel: number, command: number, payload: Uint8Array, options: ExchangeOptions): Promise<ExchangeResult> {
  return new Promise<ExchangeResult>((resolve, reject) => {
    const packets = framePackets(channel, command, payload);
    let settled = false;
    let sentAll = false;
    let cancelled = false;
    let heard = false;
    let idle: ReturnType<typeof setTimeout> | null = null;
    let assembly: { data: Uint8Array; filled: number; seq: number } | null = null;
    let lastStatus = -1;

    const finish = (result: ExchangeResult | HidError, resync = false): void => {
      if (settled) return;
      settled = true;
      if (idle) clearTimeout(idle);
      unsubscribe();
      options.signal?.removeEventListener('abort', onAbort);
      transport.gone?.removeEventListener('abort', onGone);
      if (result instanceof HidError) {
        result.resync ||= resync;
        reject(result);
      } else resolve(result);
    };

    const armIdle = (ms: number, onSilence: () => void): void => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(onSilence, ms);
    };
    const silent = (): void => finish(new HidError('timeout', 'the security key stopped answering'), true);

    const onReport = (report: Uint8Array): void => {
      if (settled || report.length !== REPORT_SIZE || readU32(report, 0) !== channel) return;
      heard = true;
      // After CANCEL the wait is bounded as it was set: a key that keeps sending KEEPALIVE does not hold it open.
      if (!cancelled) armIdle(options.idleTimeoutMs, silent);
      const marker = report[4]!;
      if (marker & 0x80) {
        const cmd = marker & 0x7f;
        const length = (report[5]! << 8) | report[6]!;
        if (cmd === Cmd.KEEPALIVE) {
          // A key speaks only once it holds the whole request, whether or not the last send() has resolved yet.
          sentAll = true;
          const status = report[7]!;
          if (!assembly && !options.accept && status !== lastStatus) {
            lastStatus = status;
            options.onKeepalive?.(status);
          }
          return;
        }
        if (cmd === Cmd.ERROR) {
          if (cancelled) finish(abortError());
          else finish(new HidError('device', `the security key answered ${HID_ERROR_NAMES.get(report[7]!) ?? `CTAPHID error 0x${report[7]!.toString(16)}`}`, report[7]));
          return;
        }
        if (cmd !== command) {
          if (!options.accept) finish(new HidError('protocol', `the security key answered command 0x${cmd.toString(16)}`), true);
          return;
        }
        if (length > MAX_PAYLOAD) {
          finish(new HidError('protocol', 'the security key announced a message longer than CTAPHID allows'), true);
          return;
        }
        sentAll = true;
        assembly = { data: new Uint8Array(length), filled: 0, seq: 0 };
        const take = Math.min(INIT_DATA, length);
        assembly.data.set(report.subarray(7, 7 + take), 0);
        assembly.filled = take;
      } else {
        // A continuation with no message begun is ignored, as a device ignores one.
        if (!assembly) return;
        if (marker !== assembly.seq) {
          finish(new HidError('protocol', 'the security key sent its answer out of sequence'), true);
          return;
        }
        assembly.seq += 1;
        const take = Math.min(CONT_DATA, assembly.data.length - assembly.filled);
        assembly.data.set(report.subarray(5, 5 + take), assembly.filled);
        assembly.filled += take;
      }
      if (assembly.filled < assembly.data.length) return;
      const done = assembly.data;
      assembly = null;
      if (cancelled) {
        // The answer to the cancelled request (CTAP2_ERR_KEEPALIVE_CANCEL, or a result that came first): dropped.
        finish(abortError());
        return;
      }
      if (options.accept && !options.accept(done)) return;
      finish({ payload: done });
    };

    const onAbort = (): void => {
      if (settled) return;
      if (!sentAll || !options.cancellable) {
        // Half a message may sit in the key: the next request re-synchronises the channel.
        finish(abortError(), !sentAll);
        return;
      }
      cancelled = true;
      armIdle(options.cancelWaitMs, () => finish(abortError(), true));
      const [cancel] = framePackets(channel, Cmd.CANCEL, new Uint8Array(0));
      transport.send(cancel!).catch(() => finish(abortError(), true));
    };

    const onGone = (): void => finish(new HidError('transport', 'the security key was unplugged'), true);

    const unsubscribe = transport.onReport(onReport);
    if (options.signal?.aborted) {
      finish(abortError());
      return;
    }
    if (transport.gone?.aborted) {
      onGone();
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    transport.gone?.addEventListener('abort', onGone, { once: true });
    // A transport that never takes the request is silence too.
    armIdle(options.idleTimeoutMs, silent);

    void (async () => {
      try {
        for (const packet of packets) {
          if (settled) return;
          await transport.send(packet);
        }
        sentAll = true;
        // The silence is counted from the end of the request, unless the key has spoken already (a KEEPALIVE, or an
        // abort and its CANCEL): then the timer it set stands.
        if (!settled && !cancelled && !heard) armIdle(options.idleTimeoutMs, silent);
      } catch (err) {
        finish(err instanceof HidError ? err : new HidError('transport', `a report could not be sent: ${err instanceof Error ? err.message : String(err)}`), true);
      }
    })();
  });
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** A security key's channel: CTAPHID over `transport`, one request at a time. */
export class CtapHid implements CtapDevice {
  private queue: Promise<unknown> = Promise.resolve();
  private needsResync = false;
  private readonly transport: HidTransport;
  private readonly options: Required<HidOptions>;
  readonly channel: number;
  readonly info: HidDeviceInfo;

  private constructor(transport: HidTransport, channel: number, info: HidDeviceInfo, options: Required<HidOptions>) {
    this.transport = transport;
    this.channel = channel;
    this.info = info;
    this.options = options;
  }

  /** Asks the key for a channel of its own (INIT on the broadcast channel with a fresh nonce). */
  static async open(transport: HidTransport, { onBusy, signal, ...options }: OpenOptions = {}): Promise<CtapHid> {
    const settings: Required<HidOptions> = { ...DEFAULTS, ...options };
    const sayBusy = busyTeller(onBusy);
    const busyUntil = Date.now() + settings.busyWaitMs;
    let silentUntil = Date.now() + settings.idleTimeoutMs;
    let payload: Uint8Array;
    for (;;) {
      const nonce = randomBytes(8);
      try {
        ({ payload } = await exchange(transport, BROADCAST_CID, Cmd.INIT, nonce, {
          ...settings,
          idleTimeoutMs: Math.min(INIT_WAIT_MS, settings.idleTimeoutMs),
          ...(signal ? { signal } : {}),
          cancellable: false,
          // A longer answer is allowed: later protocol versions may add fields after the first 17 bytes.
          accept: (answer) => answer.length >= 17 && sameBytes(answer.subarray(0, 8), nonce),
        }));
        break;
      } catch (err) {
        const busy = isBusy(err);
        // An error on the broadcast channel may answer another application's INIT as well: either way it is asked again.
        if (busy && Date.now() < busyUntil) silentUntil = Date.now() + settings.idleTimeoutMs;
        else if (!(err instanceof HidError && err.kind === 'timeout' && Date.now() < silentUntil)) throw err;
        if (busy) {
          sayBusy();
          await pause(BUSY_PAUSE_MS, signal);
        }
      }
    }
    const channel = readU32(payload, 8);
    if (channel === 0 || channel === BROADCAST_CID) throw new HidError('protocol', 'the security key gave a reserved channel');
    const info: HidDeviceInfo = { protocol: payload[12]!, version: [payload[13]!, payload[14]!, payload[15]!], capabilities: payload[16]! };
    return new CtapHid(transport, channel, info, settings);
  }

  cbor(payload: Uint8Array, options: TransactionOptions = {}): Promise<Uint8Array> {
    return this.request(Cmd.CBOR, payload, options, true);
  }

  msg(payload: Uint8Array, options: TransactionOptions = {}): Promise<Uint8Array> {
    return this.request(Cmd.MSG, payload, options, false);
  }

  ping(data: Uint8Array, options: TransactionOptions = {}): Promise<Uint8Array> {
    return this.request(Cmd.PING, data, options, false);
  }

  /** Requests are queued: CTAPHID allows one transaction at a time on a channel. */
  private request(command: number, payload: Uint8Array, options: TransactionOptions, cancellable: boolean): Promise<Uint8Array> {
    const run = async (): Promise<Uint8Array> => {
      const busyUntil = Date.now() + this.options.busyWaitMs;
      const sayBusy = busyTeller(options.onBusy);
      for (;;) {
        try {
          if (this.needsResync) await this.resync(options.signal);
          const { payload: answer } = await exchange(this.transport, this.channel, command, payload, { ...this.options, ...options, cancellable });
          return answer;
        } catch (err) {
          if (err instanceof HidError && err.resync) this.needsResync = true;
          if (!isBusy(err) || Date.now() >= busyUntil) throw err;
          sayBusy();
          await pause(BUSY_PAUSE_MS, options.signal);
        }
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** INIT on the channel itself: the key drops whatever it holds for this channel (CTAP 2.1, "Transaction abort"). */
  private async resync(signal: AbortSignal | undefined): Promise<void> {
    const nonce = randomBytes(8);
    await exchange(this.transport, this.channel, Cmd.INIT, nonce, {
      ...this.options,
      ...(signal ? { signal } : {}),
      cancellable: false,
      accept: (answer) => answer.length >= 17 && sameBytes(answer.subarray(0, 8), nonce) && readU32(answer, 8) === this.channel,
    });
    this.needsResync = false;
  }
}
