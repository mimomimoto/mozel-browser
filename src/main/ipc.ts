// IpcRouter: the single entry point for renderer -> main calls. Every handler gets a
// validated payload from a verified chrome sender, or the call is rejected and logged.

import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { invokeChannels, invokeSchemas, type InvokeChannel, type InvokeRequest, type InvokeResponse } from '../shared/ipc.ts';
import { ValidationError } from '../shared/validate.ts';
import { describeContents, isChromeFrameUrl } from './security.ts';

export interface InvokeContext {
  sender: WebContents;
}

type Handler<K extends InvokeChannel> = (
  request: InvokeRequest<K>,
  context: InvokeContext,
) => Promise<InvokeResponse<K>> | InvokeResponse<K>;

/**
 * Runs a handler for the window whose page sent the call: refuses it (throws) when it names what another window shows,
 * and makes the sender's window the one "the active space" means while the handler runs.
 */
export type AroundHandler = <T>(channel: string, request: unknown, sender: WebContents, run: () => T) => T;

export class IpcRouter {
  private registered = new Set<string>();

  private readonly isTrustedSender: (contents: WebContents) => boolean;
  /** Told how long each answer took: until the handler returned (the main process held), and until its answer was there. */
  private readonly timed: ((channel: string, mainMs: number, totalMs: number) => void) | undefined;
  private around: AroundHandler = (_channel, _request, _sender, run) => run();
  /**
   * Answers a call before its own handler, when it is for something another part holds (a conversation of T3 Code's:
   * main/t3/link.ts): null lets the call through to its handler. It sees only what the schema let through.
   */
  private intercept: (channel: string, request: unknown) => { value: unknown } | null = () => null;

  constructor(isTrustedSender: (contents: WebContents) => boolean, timed?: (channel: string, mainMs: number, totalMs: number) => void) {
    this.isTrustedSender = isTrustedSender;
    this.timed = timed;
  }

  setIntercept(intercept: (channel: string, request: unknown) => { value: unknown } | null): void {
    this.intercept = intercept;
  }

  /** Every handler from now on runs inside `around` (main/window-set.ts). */
  setAround(around: AroundHandler): void {
    this.around = around;
  }

  handle<K extends InvokeChannel>(channel: K, handler: Handler<K>): void {
    if (this.registered.has(channel)) throw new Error(`IPC handler already registered: ${channel}`);
    this.registered.add(channel);
    const schema = invokeSchemas[channel];
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, payload: unknown) => {
      if (!this.isTrustedSender(event.sender) || !isChromeFrameUrl(event.senderFrame?.url)) {
        console.warn(`[ipc] rejected ${channel} from untrusted ${describeContents(event.sender)}`);
        throw new Error('Rejected: untrusted sender');
      }
      let request: InvokeRequest<K>;
      try {
        request = schema.parse(payload) as InvokeRequest<K>;
      } catch (err) {
        const message = err instanceof ValidationError ? err.message : 'invalid payload';
        console.warn(`[ipc] rejected ${channel}: ${message}`);
        throw new Error(`Rejected: ${message}`, { cause: err });
      }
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
    });
  }

  /** Development check: every channel in the contract must have a handler. */
  assertComplete(): void {
    const missing = invokeChannels.filter((c) => !this.registered.has(c));
    if (missing.length > 0) throw new Error(`IPC handlers missing for: ${missing.join(', ')}`);
  }
}
