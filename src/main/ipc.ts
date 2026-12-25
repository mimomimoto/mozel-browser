// The single entry point for renderer-to-main calls. Every handler gets a validated payload from a verified chrome
// sender, or the call is rejected and logged.

import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { invokeChannels, invokeSchemas, type InvokeChannel, type InvokeRequest, type InvokeResponse } from '../shared/ipc.ts';
import { ValidationError } from '../shared/validate.ts';
import { describeContents, isChromeFrameUrl } from './security.ts';

interface InvokeContext {
  sender: WebContents;
}

type Handler<K extends InvokeChannel> = (
  request: InvokeRequest<K>,
  context: InvokeContext,
) => Promise<InvokeResponse<K>> | InvokeResponse<K>;

/**
 * Runs a handler for the window whose page sent the call: throws when the call names what another window shows, and
 * makes the sender's window the one "the active space" refers to while the handler runs.
 */
type AroundHandler = <T>(channel: InvokeChannel, request: unknown, sender: WebContents, run: () => T) => T;

export class IpcRouter {
  private readonly handlers = new Map<InvokeChannel, Handler<InvokeChannel>>();
  /** Fulfilled once every handler stands (`assertComplete`). */
  private readonly whole: Promise<void>;
  private complete: () => void = () => undefined;

  private readonly isTrustedSender: (contents: WebContents) => boolean;
  /** Told how long each call took: until the handler returned (main process busy), and until its answer resolved. */
  private readonly timed: ((channel: string, mainMs: number, totalMs: number) => void) | undefined;
  private around: AroundHandler = (_channel, _request, _sender, run) => run();
  /**
   * Answers a call before its handler when another part owns the target (a T3 Code conversation: main/t3/link.ts); null
   * passes the call on. It sees only what the schema let through.
   */
  private intercept: (channel: string, request: unknown) => { value: unknown } | null = () => null;

  constructor(isTrustedSender: (contents: WebContents) => boolean, timed?: (channel: string, mainMs: number, totalMs: number) => void) {
    this.isTrustedSender = isTrustedSender;
    this.timed = timed;
    this.whole = new Promise((resolve) => (this.complete = resolve));
    // Every channel is taken at once, before the first window is made: its page loads while main still starts (on a busy
    // Mac it is there first), and what it asks waits for its handler. Refused, it would draw an empty window for good.
    for (const channel of invokeChannels) ipcMain.handle(channel, (event, payload: unknown) => this.answer(channel, event, payload));
  }

  setIntercept(intercept: (channel: string, request: unknown) => { value: unknown } | null): void {
    this.intercept = intercept;
  }

  /** Every handler from now on runs inside `around` (main/window-set.ts). */
  setAround(around: AroundHandler): void {
    this.around = around;
  }

  handle<K extends InvokeChannel>(channel: K, handler: Handler<K>): void {
    if (this.handlers.has(channel)) throw new Error(`IPC handler already registered: ${channel}`);
    this.handlers.set(channel, handler);
  }

  private async answer(channel: InvokeChannel, event: IpcMainInvokeEvent, payload: unknown): Promise<unknown> {
    if (!this.isTrustedSender(event.sender) || !isChromeFrameUrl(event.senderFrame?.url)) {
      console.warn(`[ipc] rejected ${channel} from untrusted ${describeContents(event.sender)}`);
      throw new Error('Rejected: untrusted sender');
    }
    let request: InvokeRequest<InvokeChannel>;
    try {
      request = invokeSchemas[channel].parse(payload);
    } catch (err) {
      const message = err instanceof ValidationError ? err.message : 'invalid payload';
      console.warn(`[ipc] rejected ${channel}: ${message}`);
      throw new Error(`Rejected: ${message}`, { cause: err });
    }
    if (!this.handlers.has(channel)) await this.whole;
    const handler = this.handlers.get(channel)!;
    const taken = this.intercept(channel, request);
    if (taken) return taken.value;
    const begun = performance.now();
    const answer = this.around(channel, request, event.sender, () => handler(request, { sender: event.sender }));
    const held = performance.now() - begun;
    if (!this.timed) return answer;
    const timed = this.timed;
    const done = (): void => timed(channel, held, performance.now() - begun);
    if (answer instanceof Promise) return answer.finally(done);
    done();
    return answer;
  }

  /** Every channel in the contract has its handler, or the start fails here; what was asked before goes to them now. */
  assertComplete(): void {
    const missing = invokeChannels.filter((channel) => !this.handlers.has(channel));
    if (missing.length > 0) throw new Error(`IPC handlers missing for: ${missing.join(', ')}`);
    this.complete();
  }
}
