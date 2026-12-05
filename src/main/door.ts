// The door (shared/door.ts has the rules): a small HTTP server on this machine's loopback
// address, closed unless the user opens it. What comes through it:
//
//   POST /mcp         the Model Context Protocol. An agent of T3 Code or Orca comes through Mozel's
//                     bridge (main/mozel-bridge.ts) with the bridge's key, for Mozel's window tools
//                     and the tabs lent to its conversation. An agent that Mozel itself started
//                     comes with a token made for its conversation, kept in memory only (or by
//                     Mozel's keeper), and may ask for a task. Whatever it starts asks first.
//
// Nobody else is let in: not another machine (the server listens on 127.0.0.1 and looks at who
// calls), not a name that only resolves to this machine, no web page in any browser (a page's
// request says that it is one), and no program without one of those keys. Nothing is answered
// that would help a page read the reply.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ASKED_TASKS_MAX, MCP_BODY_MAX, MCP_VERSIONS, MESSAGES_TO_TASKS_MAX, fromBrowser, mcpReply, ownTools, SECRETS_ASKED_MAX, type BrowserTools, type McpTools, type OfferedProfile } from '../shared/door.ts';
import { WORKFLOWS_PER_HOUR } from '../shared/workflow.ts';
import type { DoorView } from '../shared/ipc.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';
import { NO_THREAD, ORCA_HEADER, orcaOfHeader, THREAD_HEADER, t3BrowserSet, threadOfHeader, type T3Caller } from '../shared/t3-door.ts';
import { MozelGate } from '../shared/mozel-mcp.ts';

const VERSION = 1;
const HOUR_MS = 60 * 60 * 1000;

interface Deps {
  file: string;
  /** A task an agent asked for, in the project of its conversation. Returns what it is called and the task's id. */
  askedTask: (threadId: string, prompt: string, agent: string | null, model?: string | null, project?: string | null, independent?: boolean) => Promise<{ title: string; taskId: string; start?: string }>;
  /** A workflow an agent asks for, its plan as sent: the user is asked to run it; the answer is what the agent is told. */
  runWorkflow?: (threadId: string, title: string, phases: string) => Promise<string>;
  /** The tools that drive the tabs lent to a conversation. */
  browser?: (threadId: string) => BrowserTools;
  /** Where the conversation is a workflow's task whose phase asks for a result of a shape: that shape, and what takes the value. */
  result?: (threadId: string) => McpTools['giveResult'];
  /** The door is about to close: what waits on it (a secret's open card) is ended first, so that its answer is sent. */
  closing?: () => void;
  /** Asks the user for a secret in the conversation's card; the reply is what the agent is told. */
  askSecret?: (threadId: string, name: string, why: string) => Promise<string>;
  /** The profiles an agent may choose for a task it starts: those the user said when to use. */
  profiles?: () => OfferedProfile[];
  /** The task a conversation belongs to, when it is one's. */
  taskOf: (threadId: string) => string | null;
  /** Whether a conversation's task was started by another conversation's agent (a child), also from before a restart. */
  isChild?: (threadId: string) => boolean;
  /** The terminals lent to a conversation (shared/terminal-lend.ts). */
  terminal?: (threadId: string) => NonNullable<McpTools['terminal']>;
  /** A child's teammates (team talk): null for a conversation that is no child. */
  team?: (threadId: string) => { list: () => Promise<string>; tell: (to: string, text: string) => Promise<string> } | null;
  /** The tasks of a conversation's project, in words for an agent. */
  listTasks: (threadId: string) => Promise<string>;
  /** A task of the project of the conversation `threadId`, read: where it stands and what it said last. */
  readTask?: (threadId: string, taskId: string) => Promise<string>;
  /** A conversation the user referred to in the asking one, as its agent reads it. */
  readConversation?: (threadId: string, conversationId: string) => Promise<string>;
  /** Words of the agent of `threadId` said to a task it started. */
  messageTask?: (threadId: string, taskId: string, text: string) => Promise<string>;
  /** An agent stops the turn of a task it started (only its own). */
  stopTask?: (threadId: string, taskId: string) => Promise<string>;
  /** Holds a message of the agent's own for its conversation until a time it chose (a wake-up). */
  wakeMe?: (threadId: string, minutes: number, words: string) => Promise<string>;
  changed?: (view: DoorView) => void;
  now?: () => number;
  /**
   * A call through the bridge for T3 Code's agents (main/mozel-bridge.ts, decision 0015 D2): the T3 thread it names in
   * its header (null: none), as Mozel knows it, with the tools for the tabs lent to it; or why it is refused.
   */
  t3Caller?: (thread: string | null) => T3Caller;
  /**
   * The same for an agent of an Orca chat (decision 0018 D4): the Orca session its bridge names (`ORCA_AGENT_SESSION_ID`),
   * as Mozel knows it; asked only where the call names no T3 thread.
   */
  orcaCaller?: (session: string) => T3Caller;
}

const loopback = (address: string | undefined): boolean => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';

export class Door {
  private readonly deps: Deps;
  private readonly now: () => number;
  private server: Server | null = null;
  private port = 0;
  private readonly saver = new DebouncedSaver(200);
  /** token → the conversation it was made for. In memory only. */
  private readonly tokens = new Map<string, string>();
  private readonly tokenOf = new Map<string, string>();
  /** When each conversation asked for a task, and which tasks were asked for by an agent (they may not ask in turn). */
  private readonly asked = new Map<string, number[]>();
  /** When each conversation asked for a workflow, within the hour. */
  private readonly flows = new Map<string, number[]>();
  private readonly secretsAsked = new Map<string, number[]>();
  /** When each conversation's agent last spoke to the tasks it started, within the hour. */
  private readonly spoke = new Map<string, number[]>();
  private readonly children = new Set<string>();
  /** The bridge's key (decision 0015 D2.1): made the first time the browser tools for T3's agents are turned on, kept. */
  private bridgeToken: string | null = null;
  /** Whether the bridge's calls are answered while the door is open (Mozel's tools for agents, their own switch). */
  private reach = { bridge: false };
  /** The guards of the window tools (shared/mozel-mcp.ts): counts, allowances, the card that waits; in memory only. */
  private readonly gate: MozelGate;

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

  /** Whether the bridge for the agents of T3 Code and Orca is let in while the door is open (Mozel's tools, their switch). */
  setReach(reach: { bridge: boolean }): void {
    // Turned off, what the user allowed "for this conversation" goes with it.
    if (!reach.bridge) this.gate.clear();
    this.reach = { ...reach };
  }

  /**
   * Where the bridge for T3's agents reaches the door, and its key, made the first time it is asked for. Null while the
   * door is closed or the bridge is off.
   */
  bridgeAccess(): { url: string; token: string } | null {
    if (!this.isOpen || !this.reach.bridge) return null;
    if (!this.bridgeToken) {
      this.bridgeToken = randomBytes(24).toString('hex');
      this.touch();
    }
    return { url: `http://127.0.0.1:${this.port}/mcp`, token: this.bridgeToken };
  }

  /** Whether a token is the bridge's, compared in the same time whatever it is. */
  private isBridge(token: string): boolean {
    return this.bridgeToken !== null && timingSafeEqual(Buffer.from(token), Buffer.from(this.bridgeToken));
  }

  get isOpen(): boolean {
    return this.server !== null;
  }

  /** The port it listens on while it is open; null while it is closed (the web sessions' second guard, main/sessions.ts). */
  get listening(): number | null {
    return this.server !== null && this.port > 0 ? this.port : null;
  }

  view(): DoorView {
    return {
      open: this.isOpen,
      port: this.isOpen ? this.port : null,
    };
  }

  /** Opens the door: listens on this machine only, at the port it had before where that is still free. */
  async open(): Promise<void> {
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
    // Nothing keeps a call open: a slow one is let go.
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    server.unref();
    this.server = server;
    this.touch();
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.tokens.clear();
    this.gate.clear();
    this.tokenOf.clear();
    // What waits on the door is answered first. A closing server waits for every connection, and an agent's call can
    // wait for the user for minutes: idle ones go at once, and whatever is still open a second later.
    this.deps.closing?.();
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), 1_000).unref();
      });
    }
    this.deps.changed?.(this.view());
  }

  // ----- an agent's way in ------------------------------------------------------------------------

  /** Where an agent of this conversation can ask for a task, and the token that lets it; null while the door is closed. */
  grant(threadId: string): { url: string; token: string } | null {
    if (!this.isOpen) return null;
    let token = this.tokenOf.get(threadId);
    if (!token) {
      token = randomBytes(24).toString('hex');
      this.tokenOf.set(threadId, token);
      this.tokens.set(token, threadId);
    }
    return { url: `http://127.0.0.1:${this.port}/mcp`, token };
  }

  // No token is taken up from Mozel's keeper (a kept run of an older build may still hold one): the tools of a
  // conversation's own token do not ask per call, and Mozel starts no agent program that would need them. Such a
  // run's calls are refused (401).

  revoke(threadId: string): void {
    const token = this.tokenOf.get(threadId);
    if (token) this.tokens.delete(token);
    this.tokenOf.delete(threadId);
    this.asked.delete(threadId);
    this.spoke.delete(threadId);
  }

  /** Words of a conversation's agent to a task it started: thirty an hour at most. */
  private spokeTo(threadId: string, task: string, text: string): Promise<string> {
    const now = this.now();
    const times = (this.spoke.get(threadId) ?? []).filter((at) => now - at < HOUR_MS);
    if (times.length >= MESSAGES_TO_TASKS_MAX) return Promise.reject(new Error(`${MESSAGES_TO_TASKS_MAX} messages an hour is the most one conversation may say to its tasks.`));
    this.spoke.set(threadId, [...times, now]);
    return this.deps.messageTask!(threadId, task, text);
  }

  /** Ten secrets an hour at most for one conversation: a card is the user's to answer, not a stream to wave through. */
  private async askedSecret(threadId: string, name: string, why: string): Promise<string> {
    const now = this.now();
    const times = (this.secretsAsked.get(threadId) ?? []).filter((at) => now - at < HOUR_MS);
    if (times.length >= SECRETS_ASKED_MAX) throw new Error(`${SECRETS_ASKED_MAX} secrets an hour is the most one conversation may ask for.`);
    this.secretsAsked.set(threadId, [...times, now]);
    return this.deps.askSecret!(threadId, name, why);
  }

  private async askedTask(threadId: string, prompt: string, agent: string | null, model: string | null = null, project: string | null = null, independent = false): Promise<string> {
    // One level deep: a task that an agent asked for does not ask for more.
    const own = this.deps.taskOf(threadId);
    if ((own && this.children.has(own)) || this.deps.isChild?.(threadId) === true) throw new Error('This task was itself asked for by an agent: it may not ask for another.');
    const now = this.now();
    const times = (this.asked.get(threadId) ?? []).filter((at) => now - at < HOUR_MS);
    if (times.length >= ASKED_TASKS_MAX) throw new Error(`${ASKED_TASKS_MAX} tasks an hour is the most one conversation may ask for.`);
    this.asked.set(threadId, [...times, now]);
    const made = await this.deps.askedTask(threadId, prompt, agent, model, project, independent);
    this.children.add(made.taskId);
    return `Started “${made.title}” (id ${made.taskId}) as a task of its own in Mozel. ${made.start ? `${made.start} ` : ''}It asks the user before it changes anything. When it ends a turn, Mozel tells you here; read_task reads it meanwhile, and message_task says something to it.`;
  }

  /** A workflow an agent asks for: one level deep and a few an hour, as tasks are; then the user is asked to run it. */
  private async askedWorkflow(threadId: string, title: string, phases: string): Promise<string> {
    const own = this.deps.taskOf(threadId);
    if ((own && this.children.has(own)) || this.deps.isChild?.(threadId) === true) throw new Error('This task was itself started for an agent: it may not ask for a workflow.');
    const now = this.now();
    const times = (this.flows.get(threadId) ?? []).filter((at) => now - at < HOUR_MS);
    if (times.length >= WORKFLOWS_PER_HOUR) throw new Error(`${WORKFLOWS_PER_HOUR} workflows an hour is the most one conversation may ask for.`);
    const answer = await this.deps.runWorkflow!(threadId, title, phases);
    this.flows.set(threadId, [...times, now]);
    return answer;
  }

  /** A task made for an agent's conversation another way (a workflow's phase): one level deep, as an asked task is. */
  adopt(taskId: string): void {
    this.children.add(taskId);
  }

  // ----- a call -----------------------------------------------------------------------------------

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const say = (code: number, text: string, type = 'text/plain; charset=utf-8'): void => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(text);
    };
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    // This machine only, by its own name (a name from elsewhere that resolves here is somebody else's page), and no
    // page at all.
    if (!loopback(req.socket.remoteAddress) || !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? '') || fromBrowser(req.headers)) return say(403, 'Not let in');
    const bearer = /^Bearer ([0-9a-f]{48})$/.exec(req.headers.authorization ?? '')?.[1];
    const bridged = pathname === '/mcp' && bearer !== undefined && this.isBridge(bearer);
    if (req.method !== 'POST') return say(405, 'POST only');
    if (pathname === '/mcp') {
      const token = bearer;
      if (bridged && !this.reach.bridge) return say(403, 'Mozel’s tools for agents are off: turn them on in Mozel, Settings › Agents');
      // A conversation's own token (or the bridge's, above); nothing else.
      const threadId = token && !bridged ? this.tokens.get(token) : undefined;
      if (!threadId && !bridged) return say(401, 'No conversation and no key by that token');
      // A version the door does not speak, named in the header after the handshake: refused, as the transport asks (400).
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
      // The bridge's call names no conversation of Mozel's own (it has no token of one).
      const set = threadId === undefined
        ? t3BrowserSet(this.bridgeCaller(req.headers), this.gate)
        : ownTools({
            startTask: (prompt, agent, model, project, independent) => this.askedTask(threadId, prompt, agent, model ?? null, project ?? null, independent === true),
            ...(this.deps.runWorkflow ? { runWorkflow: (title: string, phases: string) => this.askedWorkflow(threadId, title, phases) } : {}),
            listTasks: () => this.deps.listTasks(threadId),
            ...(this.deps.readTask ? { readTask: (task: string) => this.deps.readTask!(threadId, task) } : {}),
            ...(this.deps.readConversation ? { readConversation: (conversation: string) => this.deps.readConversation!(threadId, conversation) } : {}),
            ...(this.deps.messageTask ? { messageTask: (task: string, text: string) => this.spokeTo(threadId, task, text) } : {}),
            ...(this.deps.stopTask ? { stopTask: (task: string) => this.deps.stopTask!(threadId, task) } : {}),
            ...(this.deps.wakeMe ? { wakeMe: (minutes: number, words: string) => this.deps.wakeMe!(threadId, minutes, words) } : {}),
            ...(this.deps.askSecret ? { askSecret: (name: string, why: string) => this.askedSecret(threadId, name, why) } : {}),
            ...(this.deps.browser ? { browser: this.deps.browser(threadId) } : {}),
            ...(this.deps.terminal ? { terminal: this.deps.terminal(threadId) } : {}),
            ...((): Pick<McpTools, 'team'> => {
              const team = this.deps.team?.(threadId) ?? null;
              return team ? { team } : {};
            })(),
            ...((): Pick<McpTools, 'giveResult'> => {
              const giveResult = this.deps.result?.(threadId);
              return giveResult ? { giveResult } : {};
            })(),
          }, this.deps.profiles?.() ?? []);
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
   * Who a call through the bridge is: the T3 thread it names, else the Orca chat it names, as Mozel knows them; a T3
   * thread wins where both are named (T3 sets its own for each agent it runs, Orca's may be inherited from a terminal).
   */
  private bridgeCaller(headers: IncomingMessage['headers']): T3Caller {
    const thread = threadOfHeader(headers[THREAD_HEADER]);
    const orca = orcaOfHeader(headers[ORCA_HEADER]);
    if (thread === null && orca !== null && this.deps.orcaCaller) return this.deps.orcaCaller(orca);
    return this.deps.t3Caller ? this.deps.t3Caller(thread) : { refused: NO_THREAD };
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

/** What a call sent, as text, up to a size; null when it sends more. */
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
