// Requests, answers and notifications in lines of JSON, in both directions: what Codex's app
// server and the Agent Client Protocol speak. (Codex leaves the "jsonrpc" member out; ACP is
// JSON-RPC 2.0 as written.)

export interface RpcOptions {
  /** Whether messages carry `"jsonrpc": "2.0"`. */
  version: boolean;
  write: (line: string) => boolean;
  /** A request of the other side's: what it returns is the answer; what it throws, the error. */
  onRequest: (method: string, params: unknown, id: number | string) => unknown;
  onNotify: (method: string, params: unknown) => void;
  /**
   * The other side took one of its requests back (`$/cancel_request`, ACP since 2026-06-29): it has been answered as
   * cancelled (-32800) already, and whatever waits on it here can let go.
   */
  onCancel?: (id: number | string) => void;
}

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export class RpcPeer {
  private next = 1;
  private readonly waiting = new Map<number | string, Waiting>();
  /** The other side's requests not answered yet; one taken back is answered once, as cancelled, and its late answer dropped. */
  private readonly open = new Set<number | string>();
  private readonly options: RpcOptions;
  private closed = false;

  constructor(options: RpcOptions) {
    this.options = options;
  }

  private line(message: Record<string, unknown>): boolean {
    return this.options.write(`${JSON.stringify(this.options.version ? { jsonrpc: '2.0', ...message } : message)}\n`);
  }

  /** Asks the other side and waits for its answer. `timeoutMs` 0 waits for as long as it takes (a turn). */
  request(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('The agent’s program is gone'));
    const id = this.next;
    this.next += 1;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => this.settle(id, new Error(`The agent did not answer “${method}”`)), timeoutMs) : null;
      this.waiting.set(id, { resolve, reject, timer });
      if (!this.line({ id, method, params })) this.settle(id, new Error('The agent’s program is gone'));
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.closed) this.line({ method, params });
  }

  private settle(id: number | string, outcome: Error | { value: unknown }): void {
    const waiting = this.waiting.get(id);
    if (!waiting) return;
    this.waiting.delete(id);
    if (waiting.timer) clearTimeout(waiting.timer);
    if (outcome instanceof Error) waiting.reject(outcome);
    else waiting.resolve(outcome.value);
  }

  /** One message of the other side's. */
  feed(message: unknown): void {
    if (!isRecord(message)) return;
    const id = typeof message['id'] === 'number' || typeof message['id'] === 'string' ? message['id'] : null;
    const method = typeof message['method'] === 'string' ? message['method'] : null;
    if (method !== null && id !== null) {
      // Its request: answered whatever happens, so that it never waits on Mozel for nothing; once only.
      this.open.add(id);
      void Promise.resolve()
        .then(() => this.options.onRequest(method, message['params'], id))
        .then(
          (result) => this.open.delete(id) && this.line({ id, result: result === undefined ? null : result }),
          (error: unknown) => this.open.delete(id) && this.line({ id, error: { code: isRecord(error) && typeof error['code'] === 'number' ? error['code'] : -32603, message: error instanceof Error ? error.message : String(error) } }),
        );
      return;
    }
    if (method === '$/cancel_request' && this.options.version) {
      // The other side takes back a request of its own: answered now, as cancelled, as the protocol asks of the receiver.
      const taken = isRecord(message['params']) ? message['params']['requestId'] : undefined;
      if ((typeof taken === 'number' || typeof taken === 'string') && this.open.delete(taken)) {
        this.line({ id: taken, error: { code: -32800, message: 'Request cancelled' } });
        this.options.onCancel?.(taken);
      }
      return;
    }
    if (method !== null) {
      this.options.onNotify(method, message['params']);
      return;
    }
    if (id === null) return;
    if (isRecord(message['error'])) this.settle(id, new Error(typeof message['error']['message'] === 'string' ? message['error']['message'] : 'The agent answered with an error'));
    else this.settle(id, { value: message['result'] });
  }

  /** The program is gone: whoever still waits is told. */
  close(): void {
    this.closed = true;
    for (const id of [...this.waiting.keys()]) this.settle(id, new Error('The agent’s program ended'));
  }
}

/** An error to throw from `onRequest` for a method that is not answered. */
export function methodNotFound(method: string): Error & { code: number } {
  return Object.assign(new Error(`Mozel does not answer “${method}”`), { code: -32601 });
}
