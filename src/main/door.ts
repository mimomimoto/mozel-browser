// The door (rules in shared/door.ts): a small HTTP server on the loopback address, closed unless the user opens it.
//
//   POST /mcp   the Model Context Protocol. An agent of T3 Code or Orca comes through Mozel's bridge
//               (main/mozel-bridge.ts) with the bridge's key, for Mozel's window tools and the tabs lent to its
//               conversation. Whatever changes something asks the user first.
//
// Nobody else gets in: not another machine (it listens on 127.0.0.1 and checks the caller), not a host name that only
// resolves here, no web page in any browser (a page's request says it is one), and no program without that key. Nothing is answered that would help a page read the reply.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { MCP_BODY_MAX, MCP_VERSIONS, fromBrowser, mcpReply } from '../shared/door.ts';
import type { DoorView } from '../shared/ipc.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';
import { NO_THREAD, ORCA_HEADER, orcaOfHeader, THREAD_HEADER, t3BrowserSet, threadOfHeader, type T3Caller } from '../shared/t3-door.ts';
import { MozelGate } from '../shared/mozel-mcp.ts';

const VERSION = 1;

interface Deps {
  file: string;
  changed?: (view: DoorView) => void;
  now?: () => number;
  /**
   * Identifies a call through the bridge for T3 Code's agents (main/mozel-bridge.ts) by the T3 thread named in its
   * header (null: none): the thread with the tools for its lent tabs, or why it is refused. `over`: the call has ended
   * without its answer (whoever made it is gone, the door closed, the tools were turned off).
   */
  t3Caller?: (thread: string | null, over: AbortSignal) => T3Caller;
  /**
   * The same for an Orca chat's agent, by the Orca session its bridge names (`ORCA_AGENT_SESSION_ID`); asked only when
   * the call names no T3 thread.
   */
  orcaCaller?: (session: string, over: AbortSignal) => T3Caller;
}

const loopback = (address: string | undefined): boolean => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';

export class Door {
  private readonly deps: Deps;
  private readonly now: () => number;
  private server: Server | null = null;
  private port = 0;
  /** The last order to open or to close. The next waits for it: closed while it was still opening, the door would go on listening. */
  private ordered: Promise<void> = Promise.resolve();
  private readonly saver = new DebouncedSaver(200);
  /** The bridge's key: made the first time the browser tools for T3's agents are turned on, then kept. */
  private bridgeToken: string | null = null;
  /** Whether bridge calls are answered while the door is open (Mozel's tools for agents have their own switch). */
  private reach = { bridge: false };
  /** The guards of the window tools (shared/mozel-mcp.ts): counts, allowances, the pending card; in memory only. */
  private readonly gate: MozelGate;
  /** The bridge's calls that wait for their answer now, each with what ends it. */
  private readonly bridged = new Set<AbortController>();

  constructor(deps: Deps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.gate = new MozelGate(this.now);
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    this.port = typeof r['port'] === 'number' && Number.isInteger(r['port']) && r['port'] > 1023 && r['port'] < 65536 ? r['port'] : 0;
    this.bridgeToken = typeof r['bridge'] === 'string' && /^[0-9a-f]{48}$/.test(r['bridge']) ? r['bridge'] : null;
  }

  /** Whether the bridge for T3 Code's and Orca's agents is let in while the door is open. */
  setReach(reach: { bridge: boolean }): void {
    // Turning it off also drops what the user allowed "for this conversation", and takes back what is being asked.
    if (!reach.bridge) {
      this.gate.clear();
      this.endBridged();
    }
    this.reach = { ...reach };
  }

  private endBridged(): void {
    for (const call of [...this.bridged]) call.abort();
  }

  /** The bridge's address and key, made on first request. Null while the door is closed or the bridge is off. */
  bridgeAccess(): { url: string; token: string } | null {
    if (!this.isOpen || !this.reach.bridge) return null;
    if (!this.bridgeToken) {
      this.bridgeToken = randomBytes(24).toString('hex');
      this.touch();
    }
    return { url: `http://127.0.0.1:${this.port}/mcp`, token: this.bridgeToken };
  }

  /** Whether a token is the bridge's, compared in constant time. */
  private isBridge(token: string): boolean {
    return this.bridgeToken !== null && timingSafeEqual(Buffer.from(token), Buffer.from(this.bridgeToken));
  }

  get isOpen(): boolean {
    return this.server !== null;
  }

  /** The port while open; null while closed. The web sessions' second guard uses it (main/sessions.ts). */
  get listening(): number | null {
    return this.server !== null && this.port > 0 ? this.port : null;
  }

  view(): DoorView {
    return {
      open: this.isOpen,
      port: this.isOpen ? this.port : null,
    };
  }

  open(): Promise<void> {
    return this.inTurn(() => this.listen());
  }

  close(): Promise<void> {
    return this.inTurn(() => this.shut());
  }

  private inTurn(order: () => Promise<void>): Promise<void> {
    const done = this.ordered.then(order);
    this.ordered = done.catch(() => undefined);
    return done;
  }

  /** Opens the door on loopback only, at its previous port when that is still free. */
  private async listen(): Promise<void> {
    if (this.server) return;
    const listen = (port: number): Promise<Server> =>
      new Promise((resolve, reject) => {
        const server = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()));
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server));
      });
    const server = await listen(this.port).catch(() => listen(0));
    const address = server.address();
    this.port = address && typeof address === 'object' ? address.port : 0;
    // No call is held open: a slow one is dropped.
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    server.unref();
    this.server = server;
    this.touch();
  }

  private async shut(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.gate.clear();
    // Pending cards are taken back first. A closing server waits for every connection, and an agent's call can wait for the
    // user for minutes: idle connections close at once, the rest after one second.
    this.endBridged();
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), 1_000).unref();
      });
    }
    this.deps.changed?.(this.view());
  }

  // ----- a call -----------------------------------------------------------------------------------

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const say = (code: number, text: string, type = 'text/plain; charset=utf-8'): void => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(text);
    };
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    // Loopback only, by its own name (a foreign name that resolves here belongs to someone else's page), and no web page.
    if (!loopback(req.socket.remoteAddress) || !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? '') || fromBrowser(req.headers)) return say(403, 'Not let in');
    const bearer = /^Bearer ([0-9a-f]{48})$/.exec(req.headers.authorization ?? '')?.[1];
    const bridged = pathname === '/mcp' && bearer !== undefined && this.isBridge(bearer);
    if (req.method !== 'POST') return say(405, 'POST only');
    if (pathname === '/mcp') {
      if (!bridged) return say(401, 'No key by that token');
      if (!this.reach.bridge) return say(403, 'Mozel’s tools for agents are off: turn them on in Mozel, Settings › Agents');
      // A protocol version the door does not speak, named in the header after the handshake: 400, as the transport says.
      const named = req.headers['mcp-protocol-version'];
      if (typeof named === 'string' && !(MCP_VERSIONS as readonly string[]).includes(named)) {
        return say(400, JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `Unsupported protocol version ${named.slice(0, 40)}`, data: { supported: MCP_VERSIONS } } }), 'application/json');
      }
      const body = await read(req, MCP_BODY_MAX);
      if (body === null) return say(413, 'Too much was sent');
      let message: unknown;
      try {
        message = JSON.parse(body);
      } catch {
        return say(400, JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }), 'application/json');
      }
      const set = t3BrowserSet(this.bridgeCaller(req.headers, this.overWhen(res)), this.gate);
      const answer = await mcpReply(message, set);
      // A notification wants no answer.
      if (answer === null) {
        res.writeHead(202, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      return say(200, JSON.stringify(answer), 'application/json');
    }
    return say(404, 'Nothing here');
  }

  /**
   * Who a bridge call is: the T3 thread it names, else the Orca chat it names. A T3 thread wins when both are named: T3
   * sets its own per agent, while Orca's may be inherited from a terminal.
   */
  private bridgeCaller(headers: IncomingMessage['headers'], over: AbortSignal): T3Caller {
    const thread = threadOfHeader(headers[THREAD_HEADER]);
    const orca = orcaOfHeader(headers[ORCA_HEADER]);
    if (thread === null && orca !== null && this.deps.orcaCaller) return this.deps.orcaCaller(orca, over);
    return this.deps.t3Caller ? this.deps.t3Caller(thread, over) : { refused: NO_THREAD };
  }

  /** Ends a bridge call that waits (on the user's answer, for minutes) once nobody is there to hear of it, or it may not be answered any more. */
  private overWhen(res: ServerResponse): AbortSignal {
    const call = new AbortController();
    this.bridged.add(call);
    res.once('close', () => {
      this.bridged.delete(call);
      if (!res.writableEnded) call.abort();
    });
    return call.signal;
  }

  private touch(): void {
    this.saver.schedule(() => writeJsonFileAtomic(this.deps.file, { version: VERSION, port: this.port, ...(this.bridgeToken ? { bridge: this.bridgeToken } : {}) }));
    this.deps.changed?.(this.view());
  }

  async shutdown(): Promise<void> {
    await this.close();
    await this.saver.flush();
  }
}

/** The request body as text, up to `most` bytes; null when it is larger. */
function read(req: IncomingMessage, most: number): Promise<string | null> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > most) over = true;
      else parts.push(chunk);
    });
    req.on('end', () => resolve(over ? null : Buffer.concat(parts).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}
