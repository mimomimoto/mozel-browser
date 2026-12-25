// The link to Orca: Mozel as one more paired client of the user's own Orca on this machine, over the sealed WebSocket
// Orca's runtime listens on at 127.0.0.1 (client.ts, e2ee.ts). It finds Orca through the runtime record in Orca's data
// folder, maps Orca's repositories and chats to Mozel's projects and rows (shared/orca-shell.ts), follows the chats open
// in Mozel (a history page, then `agentSession.subscribe`), and carries out the user's actions with Orca's own commands,
// each inside Orca's mutation envelope (shared/orca-wire.ts). Orca holds the chat, so both apps show the same thread.
// Orca's settings are never changed, and a new chat starts in the access the user chose, never Orca's full-access
// default. See docs/SECURITY.md, "The link to Orca".
//
// It knows nothing of windows: it reports through the callbacks it is given.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { heldStatus, runUnderWay, type AgentHost, type AgentHostCapabilities, type AgentHostState, type AgentHostStateKind, type HostLaunchOptions, type HostLine, type HostProject, type HostScope, type HostSessionImport, type HostSessionImported, type HostView, type PairingWords } from '../../shared/agent-hosts.ts';
import { newThread, pictureType, PICTURE_MAX, reduceThread, reduceThreadAll, summaryOf, type AgentAccess, type AgentAnswer, type AgentCapabilities, type AgentCatalog, type AgentEvent, type AgentModel, type AgentProviderChoices, type AgentThread, type ThreadSummary } from '../../shared/agent.ts';
import type { Task } from '../../shared/tasks.ts';
import { driverOfInstance, summaryOfLine, taskOfLine } from '../../shared/host-kit/rows.ts';
import { lineOf, lineOfStatus, projectOf, worktreeOf, type OrcaWorktree } from '../../shared/orca-shell.ts';
import { isOrcaAttachmentPath, OrcaThread } from '../../shared/orca-thread.ts';
import { createFromOfferFields, importAnswerWords, ORCA_DISMISS, type OrcaCardBot } from '../../shared/orca-cards.ts';
import type { OrcaBot } from '../../shared/orca-bots.ts';
import { ACCESS_OF_ORCA_PERMISSION, envelope, FINGERPRINT_METHOD, ORCA_PERMISSION_OF_ACCESS, ORCA_PRESET, ORCA_PROTOCOL, orcaSessionIdOf, orcaThreadId, queuedBodyFingerprint, readAccessPaste, refusalWords } from '../../shared/orca-wire.ts';
import { OrcaCallError, OrcaSocket, type SocketMaker } from './client.ts';
import type { OrcaCredential, OrcaCredentialStore } from './credential.ts';
import { shownWords } from '../../shared/host-context.ts';
import type { HostModelCatalog, HostProvider } from '../../shared/mozel-ai.ts';
import { toLetGo } from '../host-kit/followed.ts';
import { HostDrafts } from '../host-drafts.ts';
import { type Json, obj } from '../../shared/json.ts';
import type { AttentionWhy } from '../../shared/notify-words.ts';

interface OrcaLinkDeps {
  /** Orca's data folder (`~/Library/Application Support/orca`, or a test's), which holds its runtime record. */
  dataDir: () => string;
  credentials: OrcaCredentialStore;
  socket: SocketMaker;
  /** The account Mozel declares to Orca for its messages. */
  label: string;
  version: string;
  stateChanged: (state: AgentHostState) => void;
  listChanged: () => void;
  /** One event of one chat Mozel shows, numbered like the engine's (`agent:event`). */
  event: (threadId: string, seq: number, event: AgentEvent) => void;
  attention?: (threadId: string, title: string, why: AttentionWhy) => void;
  /** Delay between connection attempts while Orca is not running (tests pass less). */
  retryMs?: number;
  /** Each of Orca's client events as it arrives (bot notices go to bots.ts). */
  clientEvent?: (event: Record<string, unknown>) => void;
  connection?: (on: boolean) => void;
  /**
   * Mozel's folder in its profile for chats started outside any project (quick chats). Orca has no chat without a
   * repository, so this folder is made a repository and added to Orca once as its "Mozel Quick Chats" project.
   * When absent (in tests), a chat in no project is refused.
   */
  scratchDir?: () => string;
  /** A card was answered from Mozel: the bots are read again now because their card records changed. */
  botsChanged?: () => void;
  /** Whether a chat is on screen now, in any window: it is not let go of. */
  shown?: (threadId: string) => boolean;
  /** The name a chat has in Mozel's own list, where it stands there: one Orca closed is asked for all the same. */
  titled?: (threadId: string) => string | null;
  /** What stands in the fields, not sent yet; in memory alone without it. */
  drafts?: HostDrafts;
}

/** The name Orca shows for the quick chats' project (`repo.add`'s `displayName`). */
const ORCA_QUICK_CHATS = 'Mozel Quick Chats';
/** Git's empty tree: the quick chats' repository has one commit that holds nothing. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const str = (value: unknown, fallback = ''): string => (typeof value === 'string' && value !== '' ? value : fallback);

interface Mirror {
  orca: OrcaThread;
  thread: AgentThread;
  seq: number;
  stop: (() => void) | null;
  loaded: boolean;
  stash: string;
  viewedAt: number;
  /** What `agentSession.options` said of the chat (models, current settings), read once per connection. */
  catalog: AgentCatalog | null;
  /** Whether the chat's agent accepts images (`agentSession.options`' `acceptsImages`); null until Orca says. */
  images: boolean | null;
  /** Whether Orca can fork the chat (`agentSession.options`' `forkSupport`); null until Orca says. */
  fork: string | null;
  /** The agent's skills Orca listed, each skill's file by name (what a message's `skills` names). */
  skills: Map<string, string>;
  agent: string;
  /** What Orca still runs after the turn ended (sub-agents, background shells), as last shown; null for none. */
  held?: string | null;
  /** What the chat's tail left out is being read (`readOlder`). */
  paging?: boolean;
}

const FOLLOWED_MAX = 16;
/** The items asked for at once (as Orca's own window asks), and the most pages read of what lies before a chat's tail. */
const HISTORY_ITEMS = 200;
const OLDER_PAGES_MAX = 20;
/** How often Orca's lists are read again while connected. The status feed reports chat changes; this catches the rest. */
const LISTS_EVERY_MS = 20_000;
/** How often Orca's rate limits are read again while connected (Orca polls its providers every 15 minutes). */
/** The one scope a paired Orca device holds, shown in Settings; desktop control is never requested. */
const ORCA_SCOPE_LIST: ReadonlyArray<HostScope> = [{ scope: 'workspace', name: 'Chats and projects', says: 'Orca’s repositories, worktrees and chats on this Mac: reading them, sending, answering, stopping, renaming, closing. Not desktop control.' }];

export class OrcaLink implements AgentHost {
  readonly id = 'orca' as const;
  readonly name = 'Orca';
  private readonly deps: OrcaLinkDeps;
  private readonly drafts: HostDrafts;
  private enabled = false;
  private socket: OrcaSocket | null = null;
  private credential: OrcaCredential | null = null;
  private stateNow: AgentHostState = { kind: 'off', origin: null, version: null, label: null, projects: 0, threads: 0, said: '', scopes: [] };
  private retryTimer: NodeJS.Timeout | null = null;
  private retryDelay = 0;
  private connecting: Promise<void> | null = null;
  private generation = 0;
  private readonly projects = new Map<string, HostProject>();
  private readonly worktrees = new Map<string, OrcaWorktree>();
  /** Orca's list rows (`agent.list`) and status feed summaries, by session; rows are built from both. */
  private readonly agentRows = new Map<string, Json>();
  private readonly statusRows = new Map<string, Json>();
  private lines = new Map<string, HostLine>();
  private readonly mirrors = new Map<string, Mirror>();
  private stops: Array<() => void> = [];
  private listsTimer: NodeJS.Timeout | null = null;
  /** Orca's lists were read since the link was turned on: one that fails later leaves the rows as they were. */
  private listsRead = false;
  private refreshTimer: NodeJS.Timeout | null = null;
  private capabilitiesSaid: string[] = [];
  /** Chats started from Mozel and not yet in Orca's list, by session id, with their start time. */
  private readonly justLaunched = new Map<string, number>();
  /**
   * Orca's agents and their models as its own pickers list them (`bots.agentChoices`, `agentSession.modelCatalog`),
   * read once per connection so a new chat in an Orca project offers Orca's agents. Null until read.
   */
  private catalogNow: { generation: number; providers: HostProvider[]; why: string | null } | null = null;
  /** The bots' chats (bots.ts): their rows sit under their bot, not in a project folder. */
  private botSessions = new Set<string>();
  /** The bots' chats that Orca closed while Mozel looked on (a new Home Chat closes the one before it). */
  private readonly botChatsOver = new Set<string>();
  /** The bots with the cards in their chats (shared/orca-cards.ts); null until bots.ts reads them. */
  private botsNow: OrcaCardBot[] | null = null;
  /** The quick chats' folder as Orca knows it (its real path) once created, and the pending creation while under way. */
  private scratchRoot: string | null = null;
  private scratchMaking: Promise<string> | null = null;

  constructor(deps: OrcaLinkDeps) {
    this.deps = deps;
    this.drafts = deps.drafts ?? new HostDrafts();
  }

  // ----- the host (shared/agent-hosts.ts) ----------------------------------------------------------

  /** Orca makes no worktree for a chat, and has no unread mark of its own. */
  capabilities(): AgentHostCapabilities {
    return { pairing: 'link', scopes: true, worktree: false, markUnread: false, openApp: true };
  }

  scopesAsked(): HostScope[] {
    return [...ORCA_SCOPE_LIST];
  }

  pairingWords(): PairingWords {
    return {
      hint: 'The link keeps working until you revoke it in Orca (Share this computer › Active links). Mozel keeps it sealed in the Keychain and talks to Orca on this Mac only; a link made for another device is refused.',
      placeholder: 'Paste the access link, orca://pair?code=…',
      // Orca 1.4.274's own wording (Settings: Remote Orca Servers, RuntimePairingUrlGenerator). Orca has no one-click pairing
      // Mozel may use: an offer made through its command line opens Orca to the network (docs/SECURITY.md).
      steps: ['In Orca, open Settings › Remote Orca Servers.', 'Under Share this computer, choose This computer as who will open the link, then press Create link.', 'Press the copy button beside Access link, then paste it here.'],
      quick: null,
    };
  }

  /** Orca's desktop app on this Mac, by bundle id; false when it is not installed. */
  async openApp(): Promise<boolean> {
    if (process.platform !== 'darwin') return false;
    return new Promise<boolean>((resolve) => execFile('open', ['-b', 'com.stablyai.orca'], (error) => resolve(!error)));
  }

  // ----- the state -------------------------------------------------------------------------------

  state(): AgentHostState {
    return this.stateNow;
  }

  private setState(kind: AgentHostStateKind, said = ''): void {
    const next: AgentHostState = { kind, origin: this.credential?.link.endpoint.replace(/^ws:\/\//, '') ?? null, version: this.stateNow.version, label: this.stateNow.label, projects: this.projects.size, threads: [...this.lines.values()].filter((line) => !line.archived && !line.deleted).length, said, scopes: kind === 'connected' ? ['workspace'] : [] };
    if (JSON.stringify(next) === JSON.stringify(this.stateNow)) return;
    this.stateNow = next;
    this.deps.stateChanged(next);
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) {
      this.disconnect();
      this.projects.clear();
      this.worktrees.clear();
      this.agentRows.clear();
      this.statusRows.clear();
      this.lines.clear();
      this.listsRead = false;
      for (const threadId of [...this.mirrors.keys()]) this.letGo(threadId);
      this.setState('off');
      this.deps.listChanged();
      return;
    }
    this.retryDelay = 0;
    void this.connect();
  }

  get on(): boolean {
    return this.enabled;
  }

  wake(): void {
    if (!this.enabled) return;
    if (this.socket?.open) {
      void this.socket.call('status.get', { probe: true }, 5_000).catch(() => this.socket?.close());
      return;
    }
    this.retryDelay = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    void this.connect();
  }

  private retry(): void {
    if (!this.enabled || this.retryTimer) return;
    const base = this.deps.retryMs ?? 2_000;
    this.retryDelay = Math.min(this.retryDelay === 0 ? base : this.retryDelay * 2, 30_000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, this.retryDelay);
    this.retryTimer.unref?.();
  }

  private disconnect(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.listsTimer) clearInterval(this.listsTimer);
    this.listsTimer = null;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    for (const stop of this.stops) stop();
    this.stops = [];
    const socket = this.socket;
    this.socket = null;
    this.generation += 1;
    // A connect under way began with what is no longer so, and ends by itself: the next one does not wait for it.
    this.connecting = null;
    socket?.close();
    for (const mirror of this.mirrors.values()) mirror.stop = null;
    if (socket) this.deps.connection?.(false);
  }

  /** Orca's runtime record (`orca-runtime.json`): whether it runs and where its socket listens. */
  private async readRuntime(): Promise<{ pid: number | null; port: number | null } | null> {
    const raw = await readFile(path.join(this.deps.dataDir(), 'orca-runtime.json'), 'utf8').catch(() => null);
    if (raw === null) return null;
    try {
      // Only the transports and the pid are read; the owner token in the same file belongs to Orca, never to Mozel.
      const meta = obj(JSON.parse(raw));
      const transports = Array.isArray(meta['transports']) ? meta['transports'].map(obj) : [];
      const ws = transports.find((one) => one['kind'] === 'websocket');
      let port: number | null = null;
      if (ws && typeof ws['endpoint'] === 'string') {
        try {
          const url = new URL(ws['endpoint']);
          port = Number(url.port) || null;
        } catch {
          port = null;
        }
      }
      const pid = typeof meta['pid'] === 'number' ? meta['pid'] : null;
      if (pid !== null) {
        try {
          process.kill(pid, 0);
        } catch {
          return null;
        }
      }
      return { pid, port };
    } catch {
      return null;
    }
  }

  private connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    const connecting = this.connectOnce().finally(() => {
      if (this.connecting === connecting) this.connecting = null;
    });
    this.connecting = connecting;
    return connecting;
  }

  private async connectOnce(): Promise<void> {
    if (!this.enabled || this.socket?.open) return;
    // A shutdown, a switch to off or a new pairing during the reads above disconnects and advances the generation. This
    // connect must then stop, or it would open a socket and stay connected while off, keeping the process alive.
    const begun = this.generation;
    const stale = (): boolean => !this.enabled || begun !== this.generation;
    const credential = this.credential ?? (await this.deps.credentials.read());
    if (stale()) return;
    if (!credential) {
      this.setState('needs-pairing');
      return;
    }
    this.credential = credential;
    const runtime = await this.readRuntime();
    if (stale()) return;
    if (!runtime) {
      this.setState('not-running', 'Orca is not running');
      return this.retry();
    }
    // Orca may listen on a different port than at pairing (its default taken by another program); its record says which.
    const endpoint = runtime.port ? `ws://127.0.0.1:${runtime.port}` : credential.link.endpoint;
    this.setState('connecting');
    const generation = (this.generation += 1);
    const socket = new OrcaSocket(endpoint, credential.link.publicKeyB64, credential.link.deviceToken, this.deps.socket, (why) => this.lost(generation, why));
    this.socket = socket;
    try {
      await socket.opened();
      const status = obj(await socket.call('status.get', {}, 15_000));
      const protocol = Number(status['runtimeProtocolVersion']);
      this.stateNow = { ...this.stateNow, version: str(status['appVersion'], str(status['version'])) || null, label: str(status['machineName']) || null };
      if (protocol !== ORCA_PROTOCOL) {
        socket.close();
        this.socket = null;
        return this.setState('protocol', `This Orca speaks runtime protocol ${Number.isFinite(protocol) ? protocol : 'unknown'}; Mozel speaks ${ORCA_PROTOCOL}. Use Orca itself until Mozel is updated`);
      }
      this.capabilitiesSaid = Array.isArray(status['capabilities']) ? (status['capabilities'] as unknown[]).filter((one): one is string => typeof one === 'string') : [];
      if (this.capabilitiesSaid.length > 0 && !this.capabilitiesSaid.some((one) => one.startsWith('agent-session.'))) {
        socket.close();
        this.socket = null;
        return this.setState('protocol', 'This Orca has no structured chats Mozel can read. Use Orca itself until Mozel is updated');
      }
      // Orca labels the device's messages with the declared account: Mozel on this Mac, never the user's own name.
      await socket.call('host.declareAccount', { account: { id: `mozel:${credential.deviceId ?? credential.link.pairedDeviceId ?? 'device'}`.slice(0, 128), name: this.deps.label.slice(0, 80), computer: os.hostname().slice(0, 64) } }, 10_000).catch(() => undefined);
      this.retryDelay = 0;
      // The line went while the lists were awaited (`lost` said so), or the link was turned off.
      if (!(await this.follow(socket, generation))) return;
      this.setState('connected');
      this.deps.connection?.(true);
    } catch (error) {
      if (generation !== this.generation) return;
      this.socket?.close();
      this.socket = null;
      const code = error instanceof OrcaCallError ? error.code : '';
      // The line went in the middle of it: `lost` said so.
      if (code === 'lost') return this.retry();
      if (code === 'unauthorized' || code === 'device_revoked') {
        this.credential = null;
        await this.deps.credentials.write(null).catch(() => undefined);
        return this.setState('needs-pairing', 'Orca no longer knows Mozel: pair again below with a new link from Orca');
      }
      if (code === 'bad_ready') return this.setState('needs-pairing', error instanceof Error ? error.message : String(error));
      if (code === 'closed' || code === 'handshake_timeout') {
        this.setState('not-running', 'Orca is not answering on this Mac: open it, and Mozel connects by itself');
        return this.retry();
      }
      this.setState('error', error instanceof Error ? error.message : String(error));
      this.retry();
    }
  }

  private lost(generation: number, why: string): void {
    if (generation !== this.generation) return;
    this.socket = null;
    this.stops = [];
    if (this.listsTimer) clearInterval(this.listsTimer);
    this.listsTimer = null;
    for (const mirror of this.mirrors.values()) mirror.stop = null;
    this.deps.connection?.(false);
    if (!this.enabled) return;
    console.warn('[orca] the connection was lost:', why);
    this.setState('connecting', 'The connection to Orca was lost: trying again');
    this.retry();
  }

  /** Pairs with the access link the user pasted: its token becomes Mozel's sealed device credential. */
  async pairWith(text: string): Promise<void> {
    const paste = readAccessPaste(text);
    if (!paste.ok) throw new Error(paste.why);
    const link = paste.link;
    const credential: OrcaCredential = { link, deviceId: link.pairedDeviceId, pairedAt: Date.now() };
    await this.deps.credentials.write(credential);
    this.disconnect();
    this.credential = credential;
    this.enabled = true;
    this.retryDelay = 0;
    await this.connect();
    const kind = this.stateNow.kind;
    if (kind === 'needs-pairing' || kind === 'error' || kind === 'protocol') throw new Error(this.stateNow.said || 'Orca did not take the link');
  }

  /** Forgets Mozel's credential. Orca's Runtime access grants still list the device until it is revoked there. */
  async forget(): Promise<void> {
    this.disconnect();
    this.credential = null;
    await this.deps.credentials.write(null);
    this.projects.clear();
    this.worktrees.clear();
    this.agentRows.clear();
    this.statusRows.clear();
    this.lines.clear();
    this.listsRead = false;
    for (const threadId of [...this.mirrors.keys()]) this.letGo(threadId);
    this.setState(this.enabled ? 'needs-pairing' : 'off');
    this.deps.listChanged();
  }

  // ----- the lists ---------------------------------------------------------------------------------

  /** Reads and follows Orca's lists; true once they are there, false when the line went (or the link was turned off) before. */
  private async follow(socket: OrcaSocket, generation: number): Promise<boolean> {
    // Without a first list "connected" would say that Orca has no chat, and every row would go: a failure ends the connect.
    if (this.listsRead) await this.refreshLists(socket, generation);
    else await this.readLists(socket, generation);
    if (generation !== this.generation || !socket.open) return false;
    // Orca's status feed pushes every chat's projected status as it changes; the list is read again at each change.
    // The link counts as connected once the first snapshot arrives (or after 5 s), so rows are complete from the start.
    let gotSnapshot: () => void = () => undefined;
    const firstSnapshot = new Promise<void>((resolve) => {
      gotSnapshot = resolve;
    });
    const status = socket.stream(
      'agentSession.subscribeStatus',
      undefined,
      (event) => {
        if (generation !== this.generation) return;
        const e = obj(event);
        if (e['type'] === 'snapshot') {
          gotSnapshot();
          this.statusRows.clear();
          for (const session of Array.isArray(e['sessions']) ? e['sessions'].map(obj) : []) if (str(session['sessionId'])) this.statusRows.set(str(session['sessionId']), session);
          for (const named of Array.isArray(e['conversationNames']) ? e['conversationNames'].map(obj) : []) {
            const row = this.statusRows.get(str(named['sessionId']));
            if (row && typeof named['conversationName'] === 'string') this.statusRows.set(str(named['sessionId']), { ...row, conversationName: named['conversationName'] });
          }
          this.rebuildLines();
        } else if (e['type'] === 'status') {
          const session = obj(e['session']);
          if (str(session['sessionId'])) this.statusRows.set(str(session['sessionId']), session);
          this.rebuildLines();
          this.scheduleRefresh(socket, generation);
        }
      },
    );
    this.stops.push(status.stop);
    void status.ended.then((exit) => {
      if (generation === this.generation && !exit.ok && exit.error !== 'Stopped') socket.close();
    });
    // Orca's client events (a repository added, a worktree made or removed): the lists are read again.
    const events = socket.stream(
      'runtime.clientEvents.subscribe',
      {},
      (event) => {
        if (generation !== this.generation) return;
        if (obj(event)['type'] === 'ready') return;
        this.deps.clientEvent?.(obj(event));
        // A bot's notice goes to bots.ts. Other events re-read the lists (a bot's chat also stands in Orca's list and is read
        // with it on its own status).
        if (obj(event)['type'] !== 'botsChanged') this.scheduleRefresh(socket, generation);
      },
      () => ({ method: 'runtime.clientEvents.unsubscribe', params: {} }),
    );
    this.stops.push(events.stop);
    this.listsTimer = setInterval(() => void this.refreshLists(socket, generation), LISTS_EVERY_MS);
    this.listsTimer.unref?.();
    void this.readCatalog(socket, generation);
    let waited: NodeJS.Timeout | undefined;
    await Promise.race([firstSnapshot, status.ended, new Promise((resolve) => (waited = setTimeout(resolve, 5_000)))]);
    clearTimeout(waited);
    if (generation !== this.generation || !socket.open) return false;
    for (const [threadId, mirror] of this.mirrors) {
      mirror.stop = null;
      this.subscribe(threadId, mirror);
    }
    return true;
  }

  private scheduleRefresh(socket: OrcaSocket, generation: number): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshLists(socket, generation);
    }, 300);
    this.refreshTimer.unref?.();
  }

  /** The lists read again: one that fails leaves the rows as they were until the next. */
  private async refreshLists(socket: OrcaSocket, generation: number): Promise<void> {
    await this.readLists(socket, generation).catch((error: unknown) => {
      if (generation === this.generation) console.warn('[orca] the lists could not be read:', error instanceof Error ? error.message : error);
    });
  }

  /** Orca's repositories, their worktrees and its chats, read whole. */
  private async readLists(socket: OrcaSocket, generation: number): Promise<void> {
    const [repos, worktrees, agents] = await Promise.all([socket.call('repo.list', {}, 20_000), socket.call('worktree.list', {}, 20_000), socket.call('agent.list', {}, 20_000)]);
    if (generation !== this.generation) return;
    this.projects.clear();
    for (const raw of Array.isArray(obj(repos)['repos']) ? (obj(repos)['repos'] as unknown[]) : []) {
      const project = projectOf(raw);
      if (project) this.projects.set(project.id, project);
    }
    this.worktrees.clear();
    for (const raw of Array.isArray(obj(worktrees)['worktrees']) ? (obj(worktrees)['worktrees'] as unknown[]) : []) {
      const worktree = worktreeOf(raw);
      if (worktree) this.worktrees.set(worktree.id, worktree);
    }
    this.agentRows.clear();
    for (const raw of Array.isArray(obj(agents)['agents']) ? (obj(agents)['agents'] as unknown[]).map(obj) : []) {
      const id = str(raw['orcaSessionId']) || str(raw['sessionId']);
      if (id && str(raw['kind'], 'chat') === 'chat') this.agentRows.set(id, raw);
    }
    this.listsRead = true;
    this.rebuildLines();
  }

  /** The rows: Orca's list says which chats exist (a closed one leaves it); the status feed says the state of each. */
  private rebuildLines(): void {
    const before = this.lines;
    const next = new Map<string, HostLine>();
    for (const [id, row] of this.agentRows) {
      const listed = lineOf(row, this.worktrees);
      if (!listed) continue;
      const status = this.statusRows.get(id);
      const live = status ? lineOfStatus(status, this.worktrees) : null;
      const line: HostLine = live
        ? { ...listed, model: live.model ?? listed.model, runtimeMode: live.runtimeMode || listed.runtimeMode, interactionMode: live.interactionMode, status: live.status, activity: live.activity, held: live.held ?? null, pending: live.pending, lastError: live.lastError, lastSaid: live.lastSaid || listed.lastSaid, workingSince: live.workingSince, lastRunEnded: live.lastRunEnded ?? listed.lastRunEnded, title: listed.title || live.title, updatedAt: Math.max(listed.updatedAt, live.updatedAt), projectId: listed.projectId || live.projectId }
        : listed;
      next.set(id, line);
    }
    // A chat Mozel just launched appears in the status feed before Orca's list names it.
    for (const [id, at] of this.justLaunched) {
      if (next.has(id) || Date.now() - at > 60_000) {
        this.justLaunched.delete(id);
        continue;
      }
      const status = this.statusRows.get(id);
      const line = status ? lineOfStatus(status, this.worktrees) : (before.get(id) ?? null);
      if (line) next.set(id, line);
    }
    this.lines = next;
    for (const [id, line] of next) {
      const was = before.get(id);
      if (!was || this.mirrors.has(line.threadId)) continue;
      if (!was.pending && line.pending?.blocking) this.deps.attention?.(line.threadId, line.title, 'request');
      // Not while Orca still runs what the turn left: done comes when that ends.
      else if (was.activity && !line.activity && !line.held) this.deps.attention?.(line.threadId, line.title, line.status === 'failed' ? 'failed' : 'done');
      else if (was.held && !line.held && !line.activity) this.deps.attention?.(line.threadId, line.title, line.status === 'failed' ? 'failed' : 'done');
    }
    for (const [threadId, mirror] of this.mirrors) if (mirror.loaded) this.hold(threadId, mirror);
    this.setState(this.socket?.open ? 'connected' : this.stateNow.kind, this.stateNow.kind === 'connected' ? '' : this.stateNow.said);
    this.deps.listChanged();
  }

  projectList(): HostProject[] {
    return [...this.projects.values()];
  }

  projectOfRoot(root: string): HostProject | null {
    return [...this.projects.values()].find((project) => project.root === root) ?? null;
  }

  /** Mozel's quick chats' project in Orca, if Orca knows it: its folder in Mozel's profile, created and added once. */
  scratchProject(): HostProject | null {
    const root = this.scratchRootNow();
    return root ? this.projectOfRoot(root) : null;
  }

  isScratch(threadId: string): boolean {
    const scratch = this.scratchProject();
    return scratch !== null && this.line(threadId)?.projectId === scratch.id;
  }

  /** The quick chats' folder by its real path (as given to Orca), once it exists; null without the folder. */
  private scratchRootNow(): string | null {
    if (this.scratchRoot) return this.scratchRoot;
    const dir = this.deps.scratchDir?.();
    if (!dir || !existsSync(dir)) return null;
    try {
      this.scratchRoot = realpathSync(dir);
    } catch {
      return null;
    }
    return this.scratchRoot;
  }

  threads(): Array<HostLine & { root: string; project: HostProject | null }> {
    return [...this.lines.values()]
      .filter((line) => !line.archived && !line.deleted)
      .map((line) => {
        const project = this.projects.get(line.projectId) ?? null;
        return { ...line, project, root: project?.root ?? line.worktreePath ?? '' };
      })
      .filter((line) => line.root !== '');
  }

  line(threadId: string): HostLine | null {
    const id = orcaSessionIdOf(threadId);
    return id ? (this.lines.get(id) ?? null) : null;
  }

  owns(threadId: string): boolean {
    const id = orcaSessionIdOf(threadId);
    return id !== null && (this.lines.has(id) || this.mirrors.has(threadId));
  }

  /** These chats' lines (of those named; else of all Orca lists). */
  private linesOf(of?: ReadonlySet<string>): Array<HostLine & { root: string; project: HostProject | null }> {
    return of ? this.threads().filter((line) => of.has(line.threadId)) : this.threads();
  }

  summaries(of?: ReadonlySet<string>): ThreadSummary[] {
    return this.linesOf(of).map((line) => {
      const mirror = this.mirrors.get(line.threadId);
      const cwd = line.worktreePath ?? line.root;
      // Orca's own preset on every row: the row facts' default names T3 Code, which would show in Orca's git panel.
      if (!mirror?.loaded) return { ...summaryOfLine(line, cwd), presetId: ORCA_PRESET };
      const summary = summaryOf(mirror.thread);
      // What the chat runs on, for the sidebar's host sections: the model the chat reports, else the list's.
      return { ...summary, title: line.title, updatedAt: Math.max(summary.updatedAt, line.updatedAt), runsOn: { agent: line.providerInstanceId, model: mirror.thread.model ?? line.model } };
    });
  }

  tasks(tabOf: (threadId: string) => string | null, of?: ReadonlySet<string>): Task[] {
    return this.linesOf(of).map((line) => ({ ...taskOfLine({ ...line, threadId: line.threadId }, line.project, tabOf(line.threadId)), presetId: ORCA_PRESET }));
  }

  projectOfThread(threadId: string): HostProject | null {
    const line = this.line(threadId);
    return line ? (this.projects.get(line.projectId) ?? null) : null;
  }

  facts(threadId: string): AgentThread | undefined {
    const mirror = this.mirrors.get(threadId);
    if (mirror?.loaded) return mirror.thread;
    const line = this.line(threadId);
    if (!line) return undefined;
    const now = Date.now();
    const thread = this.placeholder(line);
    const working = runUnderWay(line);
    return { ...thread, status: working ? 'working' : line.pending ? 'waiting' : 'idle', turns: working || line.lastRunEnded !== null ? [{ ...newThread({ id: 'x', presetId: ORCA_PRESET, driver: thread.driver, cwd: thread.cwd, title: '', access: 'full' }, now).turns[0]!, id: 'line', status: working ? 'running' : 'completed', startedAt: line.workingSince ?? now, endedAt: working ? null : line.lastRunEnded }] : [], requests: line.pending ? [{ id: line.pending.id, kind: 'permission', title: '', detail: '', at: line.pending.at } as unknown as AgentThread['requests'][number]] : [], queue: [] };
  }

  // ----- a chat --------------------------------------------------------------------------------------

  private placeholder(line: HostLine): AgentThread {
    const root = this.projects.get(line.projectId)?.root ?? '';
    const thread = newThread({ id: line.threadId, presetId: ORCA_PRESET, driver: driverOfInstance(line.providerInstanceId), cwd: line.worktreePath ?? root, title: line.title, access: ACCESS_OF_ORCA_PERMISSION[line.runtimeMode] ?? 'full' }, Date.now());
    return { ...thread, model: line.model, plan: line.interactionMode === 'plan' };
  }

  view(threadId: string): HostView | null {
    const id = orcaSessionIdOf(threadId);
    // A bot's chat that just opened appears before Orca's list names it, and one closed in Orca is kept by Orca without
    // being listed: each gets a line of its own.
    const title = id && !this.lines.has(id) ? (this.botSessions.has(id) ? 'Chat' : (this.deps.titled?.(threadId) ?? null)) : null;
    const line = id ? (this.lines.get(id) ?? (title !== null ? (lineOf({ orcaSessionId: id, kind: 'chat', agent: 'claude', title }, this.worktrees) ?? undefined) : undefined)) : undefined;
    let mirror = this.mirrors.get(threadId);
    if (!mirror) {
      if (!line) return null;
      mirror = { orca: new OrcaThread({ readPaste: readOrcaPaste, bots: () => this.botsNow }), thread: this.placeholder(line), seq: this.numbered.get(threadId) ?? 0, stop: null, loaded: false, stash: '', viewedAt: Date.now(), catalog: null, images: null, fork: null, skills: new Map(), agent: line.providerInstanceId };
      this.mirrors.set(threadId, mirror);
      this.trim();
    }
    mirror.viewedAt = Date.now();
    if (!mirror.stop) this.subscribe(threadId, mirror);
    const agent = line?.providerInstanceId ?? mirror.agent;
    return { thread: { ...mirror.thread, draft: this.drafts.get(threadId), stash: mirror.stash }, seq: mirror.seq, capabilities: this.capabilitiesOf(mirror), catalog: mirror.catalog ?? { models: [], commands: [], skills: [], modes: [], version: null }, agent: `${agentName(agent)} · Orca` };
  }

  followed(threadId: string): number | null {
    const mirror = this.mirrors.get(threadId);
    if (!mirror) return null;
    mirror.viewedAt = Date.now();
    return mirror.seq;
  }

  thread(threadId: string): AgentThread | undefined {
    return this.mirrors.get(threadId)?.thread;
  }

  private trim(): void {
    for (const threadId of toLetGo(this.mirrors, FOLLOWED_MAX, (one) => this.deps.shown?.(one) === true)) this.letGo(threadId);
  }

  /** The last event's number of each chat let go of: followed again, it goes on from there, so that a page's old copy never passes for the new. */
  private readonly numbered = new Map<string, number>();

  private letGo(threadId: string): void {
    const mirror = this.mirrors.get(threadId);
    if (!mirror) return;
    mirror.stop?.();
    this.numbered.set(threadId, mirror.seq);
    this.mirrors.delete(threadId);
  }

  private capabilitiesOf(mirror?: Mirror): AgentCapabilities {
    // While a turn runs, Orca queues a message (`queue-if-active`, Return) or steers it in (Orca 1.4.284 stops the run and
    // the message becomes the next turn). Orca takes no words with a refusal, so they go as the next message. Images go as
    // a paired device sends them: uploaded into the chat's attachment store, then referenced by the message (`image-ref`),
    // when the chat's agent accepts them (`acceptsImages`; allowed until Orca says). A branch is Orca's fork of a chat
    // (`agentSession.create` with `forkFrom`) when Orca says the agent supports it.
    return { steer: true, steerSays: ORCA_STEER, images: mirror?.images !== false, ...(mirror?.images === false ? { noImages: NO_PICTURES } : {}), plan: true, access: ['supervised', 'accept-edits', 'auto', 'full'], refusalWords: false, fork: mirror?.fork != null && mirror.fork !== 'unsupported', followUp: 'queue' };
  }

  private subscribe(threadId: string, mirror: Mirror): void {
    const socket = this.socket;
    const id = orcaSessionIdOf(threadId);
    if (!socket?.open || !id) return;
    const generation = this.generation;
    let stopped = false;
    mirror.stop = () => {
      stopped = true;
    };
    void (async () => {
      try {
        if (!mirror.catalog) {
          const options = obj(await socket.call('agentSession.options', { sessionId: id }, 20_000).catch(() => ({})));
          // The agent's own commands and skills, as Orca's composer offers them after `/` and `$` (`agentSession.commands`).
          const commands = obj(await socket.call('agentSession.commands', { sessionId: id }, 20_000).catch(() => ({})));
          if (generation !== this.generation || this.mirrors.get(threadId) !== mirror || stopped) return;
          mirror.catalog = catalogOf(options, commands);
          mirror.skills = skillPathsOf(commands);
          if (typeof options['acceptsImages'] === 'boolean') mirror.images = options['acceptsImages'];
          if (typeof options['forkSupport'] === 'string') mirror.fork = options['forkSupport'];
          const current = obj(options['current']);
          const settings: Extract<AgentEvent, { type: 'settings' }> = { type: 'settings' };
          if (typeof current['model'] === 'string') settings.model = current['model'];
          if (typeof current['effort'] === 'string') settings.effort = current['effort'];
          if (typeof current['permissionMode'] === 'string') settings.access = ACCESS_OF_ORCA_PERMISSION[current['permissionMode']] ?? 'full';
          if (typeof current['interactionMode'] === 'string') settings.plan = current['interactionMode'] === 'plan';
          if (Object.keys(settings).length > 1) this.applyQuiet(mirror, settings);
        }
        const tail = await socket.call('agentSession.history', { sessionId: id, direction: 'tail', limit: HISTORY_ITEMS }, 30_000);
        if (generation !== this.generation || this.mirrors.get(threadId) !== mirror || stopped) return;
        let events = mirror.orca.reset(tail);
        // Followed again (Orca was away): what stands above the tail is read again first, or it would go from the page for
        // a moment, and the reader's place with it.
        if (mirror.loaded && (await this.olderPages(id, mirror, () => generation === this.generation && this.mirrors.get(threadId) === mirror && !stopped))) events = mirror.orca.again();
        if (generation !== this.generation || this.mirrors.get(threadId) !== mirror || stopped) return;
        this.rebuild(threadId, mirror, events);
        mirror.loaded = true;
        this.tellAgain(threadId, mirror);
        this.hold(threadId, mirror);
        this.deps.listChanged();
        const cursor = mirror.orca.cursor;
        const stream = socket.stream(
          'agentSession.subscribe',
          { sessionId: id, ...(cursor ? { cursor } : {}) },
          (event) => {
            if (generation !== this.generation || this.mirrors.get(threadId) !== mirror) return;
            const got = mirror.orca.stream(event);
            if (got.ended) return;
            if (got.reset) {
              this.rebuild(threadId, mirror, got.events);
              this.tellAgain(threadId, mirror);
              this.deps.listChanged();
              void this.readOlder(threadId, mirror);
              return;
            }
            const before = mirror.thread;
            for (const one of got.events) this.apply(threadId, mirror, one);
            if (mirror.thread !== before) this.heard(threadId, before, mirror.thread);
          },
          (requestId) => ({ method: 'agentSession.unsubscribe', params: { sessionId: id, subscriptionId: requestId } }),
        );
        if (stopped) return stream.stop();
        mirror.stop = stream.stop;
        void this.readOlder(threadId, mirror);
        void stream.ended.then((exit) => {
          if (generation !== this.generation || this.mirrors.get(threadId) !== mirror) return;
          if (exit.error === 'Stopped') return;
          // Orca ended the stream (the chat was closed or deleted there, or the socket dropped). The chat is followed again when
          // next shown, and the list is read now because a closed chat leaves it.
          mirror.stop = null;
          if (this.socket?.open) this.scheduleRefresh(this.socket, this.generation);
        });
      } catch (error) {
        if (generation !== this.generation) return;
        console.warn('[orca] a chat could not be followed:', error instanceof Error ? error.message : error);
        mirror.stop = null;
      }
    })();
  }

  /** Reads the pages before the items kept, as Orca's own window does on the way up. True when they brought any. */
  private async olderPages(id: string, mirror: Mirror, still: () => boolean): Promise<boolean> {
    if (mirror.paging) return false;
    mirror.paging = true;
    let added = false;
    try {
      for (let page = 0; mirror.orca.older !== null && page < OLDER_PAGES_MAX && this.socket?.open; page += 1) {
        const from = mirror.orca.older;
        const result = await this.socket.call('agentSession.history', { sessionId: id, direction: 'before', cursor: from, limit: HISTORY_ITEMS }, 30_000);
        if (!still()) return false;
        // (Orca rebuilt the chat's journal meanwhile: its new tail names its own oldest item.)
        if (mirror.orca.older !== from) continue;
        added = mirror.orca.addOlder(result) || added;
      }
    } catch (error) {
      console.warn('[orca] older messages could not be read:', error instanceof Error ? error.message : error);
    } finally {
      mirror.paging = false;
    }
    return added;
  }

  /**
   * Reads what a chat's tail left out, behind what is shown. The chat is put together again, and read again by the page,
   * once, after the last page (or a failed one): each time is the whole chat.
   */
  private async readOlder(threadId: string, mirror: Mirror): Promise<void> {
    const id = orcaSessionIdOf(threadId);
    const generation = this.generation;
    const still = (): boolean => generation === this.generation && this.mirrors.get(threadId) === mirror;
    if (!id || !(await this.olderPages(id, mirror, still)) || !still()) return;
    this.rebuild(threadId, mirror, mirror.orca.again());
    this.tellAgain(threadId, mirror);
    this.hold(threadId, mirror);
  }

  /** The chat was rebuilt from Orca's history page: the renderer's copy is stale, so it reads the chat again. */
  private rebuild(threadId: string, mirror: Mirror, events: AgentEvent[]): void {
    const line = this.line(threadId);
    let thread = line ? this.placeholder(line) : { ...mirror.thread, entries: [], turns: [], requests: [], queue: [] };
    thread = { ...thread, model: mirror.thread.model ?? thread.model, effort: mirror.thread.effort, access: mirror.thread.access, plan: mirror.thread.plan };
    const now = Date.now();
    thread = reduceThreadAll(thread, events, now);
    // What ended after the user last viewed the chat is unread; the rest was seen.
    const unseen = mirror.orca.lastEnded !== null && mirror.orca.lastEnded > mirror.viewedAt;
    thread = reduceThread(thread, { type: unseen ? 'unseen' : 'seen' }, now);
    mirror.thread = thread;
  }

  private tellAgain(threadId: string, mirror: Mirror): void {
    // A sequence number was skipped: the renderer reads the whole thread again.
    mirror.seq += 2;
    this.deps.event(threadId, mirror.seq, { type: 'reread' });
  }

  private applyQuiet(mirror: Mirror, event: AgentEvent): void {
    mirror.thread = reduceThread(mirror.thread, event, Date.now());
  }

  private apply(threadId: string, mirror: Mirror, event: AgentEvent): void {
    const next = reduceThread(mirror.thread, event, Date.now());
    if (next === mirror.thread) return;
    mirror.thread = next;
    if (!mirror.loaded) return;
    mirror.seq += 1;
    this.deps.event(threadId, mirror.seq, event);
    if (event.type !== 'status') this.hold(threadId, mirror);
  }

  /** The followed chat counts as working while Orca runs what its turn left (the status feed's `children`). */
  private hold(threadId: string, mirror: Mirror): void {
    const held = this.lines.get(orcaSessionIdOf(threadId) ?? '')?.held ?? null;
    const was = mirror.held ?? null;
    const event = heldStatus(mirror.thread, held, was);
    mirror.held = held;
    if (event) this.apply(threadId, mirror, event);
    if (was !== null && held === null && mirror.thread.turns.at(-1)?.status !== 'running') this.deps.attention?.(threadId, mirror.thread.title, 'done');
  }

  private heard(threadId: string, before: AgentThread, after: AgentThread): void {
    if (after.requests.length > before.requests.length) this.deps.attention?.(threadId, after.title, 'request');
    const last = after.turns.at(-1);
    // Done waits while Orca still runs what the turn left; `hold` reports it when that ends.
    if (last && last.status !== 'running' && before.turns.at(-1)?.status === 'running' && (last.status === 'failed' || !this.mirrors.get(threadId)?.held)) this.deps.attention?.(threadId, after.title, last.status === 'failed' ? 'failed' : 'done');
    if (JSON.stringify(summaryOf(before)) !== JSON.stringify(summaryOf(after))) this.deps.listChanged();
  }

  // ----- what the user does in Mozel -------------------------------------------------------------

  private need(threadId: string): { id: string; mirror: Mirror | undefined; socket: OrcaSocket } {
    const id = orcaSessionIdOf(threadId);
    if (!id) throw new Error('Not a chat of Orca’s');
    const socket = this.socket;
    if (!socket?.open) throw new Error('Orca is not connected: open Orca, and Mozel connects by itself');
    return { id, mirror: this.mirrors.get(threadId), socket };
  }

  /** The session's fence for an envelope: the followed chat's, else read from a history page now. */
  private async fence(socket: OrcaSocket, id: string, mirror: Mirror | undefined): Promise<number | null> {
    if (mirror?.loaded && mirror.orca.fence !== null) return mirror.orca.fence;
    const tail = obj(await socket.call('agentSession.history', { sessionId: id, direction: 'tail', limit: 1 }, 20_000));
    const page = obj(tail['page']);
    return typeof page['fence'] === 'number' ? page['fence'] : typeof tail['fence'] === 'number' ? tail['fence'] : null;
  }

  /**
   * One mutation of a chat inside Orca's envelope, with the fields fingerprinted as Orca hashes them; a refusal is thrown
   * in Orca's words. A stale fence (another client wrote meanwhile) is read again once and the mutation resent.
   */
  private async mutate(socket: OrcaSocket, id: string, mirror: Mirror | undefined, method: string, fields: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Json> {
    const fingerprintMethod = FINGERPRINT_METHOD[method] ?? method;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const fence = await this.fence(socket, id, mirror);
      const answer = obj(await socket.call(method, { envelope: envelope(fingerprintMethod, id, fields, fence), ...fields, ...extra }, 60_000));
      if (answer['ok'] !== false) {
        if (typeof answer['fence'] === 'number' && mirror) mirror.orca.fence = answer['fence'];
        return answer;
      }
      const refusal = obj(answer['refusal']);
      const reason = str(obj(refusal['details'])['reason']);
      if (attempt === 0 && /fence|stale|conflict/i.test(`${str(refusal['code'])} ${reason}`) && mirror) {
        mirror.orca.fence = null;
        continue;
      }
      throw new Error(refusalWords(refusal));
    }
    throw new Error('Orca refused it twice');
  }

  /** A user message: a new turn when idle; while a run works, queued after it, or steered into it on Send Now. */
  async send(threadId: string, message: { text: string; steer: boolean; images?: ReadonlyArray<{ mediaType: string; data: string }>; context?: unknown; fresh?: boolean }): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const text = message.text.trim();
    const images = message.images ?? [];
    if (text === '' && images.length === 0) throw new Error('Nothing to send');
    // `/compact` (with what to keep, if given) is Orca's own command on the chat's context, not text for the agent.
    const compact = images.length === 0 ? /^\/compact(?:\s+([\s\S]+))?$/.exec(text) : null;
    if (compact) {
      await this.conversationCommand(threadId, 'compact', compact[1]?.trim());
      return;
    }
    if (images.length > 0 && mirror?.images === false) throw new Error(NO_PICTURES);
    const body = messageBody(text, await this.upload(socket, id, images), skillsNamed(text, mirror?.skills ?? new Map()));
    // While a run works: queued after it (`queue-if-active`, Return), or steered into it (no `delivery`, which Orca's send
    // admission treats as `deliveryMode: 'steer'`; Send Now, Cmd+Return).
    const fields: Record<string, unknown> = this.active(threadId, mirror) && !message.steer ? { body, delivery: 'queue-if-active' } : { body };
    await this.mutate(socket, id, mirror, 'agentSession.send', fields);
  }

  /**
   * Whether the chat is working: from the followed chat's journal, or from Orca's status feed for a chat not followed yet
   * (for example a bot's Home Chat opened while its first-run turn runs). In Orca 1.4.274 a plain send to a working chat
   * interrupts its run ("Interrupted after 0s"), so a message sent then must wait its turn.
   */
  private active(threadId: string, mirror: Mirror | undefined): boolean {
    const listed = this.line(threadId);
    return mirror?.loaded ? mirror.orca.activeTurn() !== null : (listed?.activity ?? null) !== null || (listed?.pending ?? null) !== null;
  }

  /**
   * Orca's commands on a chat's context (Orca 1.4.284's `agentSession.conversationCommand`: `clear` or `compact`, a
   * `workspace` method for a paired device), in their envelope, as its composer sends `/clear` and `/compact`: queued
   * after a working run (`queue-if-active`), with the text to keep for `/compact`. Orca says which commands the chat's
   * agent has (`agentSession.options`' `conversationCommands`); a missing one is reported.
   */
  async conversationCommand(threadId: string, command: 'clear' | 'compact', instructions?: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const offered = mirror?.catalog?.commands.map((one) => one.name) ?? null;
    if (offered !== null && !offered.includes(command)) throw new Error(`Orca has no /${command} for this chat’s agent`);
    const fields: Record<string, unknown> = { command, ...(command === 'compact' && instructions ? { instructions } : {}), ...(this.active(threadId, mirror) ? { delivery: 'queue-if-active' } : {}) };
    const answer = await this.mutate(socket, id, mirror, 'agentSession.conversationCommand', fields);
    // An older Orca restarted a cleared chat as a new one: it is listed under its new id, so the lists are read again.
    if (str(obj(answer['value'])['replacementSessionId']) !== '') this.scheduleRefresh(socket, this.generation);
  }

  /**
   * Uploads a message's images into the chat's attachment store as Orca's paired clients do (Orca 1.4.284's
   * `agentSessionAttachment.uploadStart` / `uploadAppend` / `uploadCommit`, `workspace` methods for a paired device):
   * a name like a pasted image (`orca-paste-<ms>-<uuid>.<ext>`, shown as "Pasted image"), the bytes in Orca's chunk size
   * from offset 0, then the commit, which answers with the stored file's path. A failure aborts the upload (Orca drops the
   * partial file) and is reported in Orca's words. Returns the paths in order.
   */
  private async upload(socket: OrcaSocket, sessionId: string, images: ReadonlyArray<{ mediaType: string; data: string }>): Promise<string[]> {
    const paths: string[] = [];
    for (const image of images) {
      const bytes = Buffer.from(image.data, 'base64');
      const name = `orca-paste-${Date.now()}-${randomUUID()}.${PICTURE_ENDING[image.mediaType] ?? 'png'}`;
      const uploadId = str(obj(await socket.call('agentSessionAttachment.uploadStart', { sessionId, name, byteLength: bytes.length }, 30_000))['uploadId']);
      if (uploadId === '') throw new Error('Orca did not take the picture');
      try {
        for (const append of uploadAppends(bytes)) await socket.call('agentSessionAttachment.uploadAppend', { uploadId, ...append }, 60_000);
        const stored = str(obj(await socket.call('agentSessionAttachment.uploadCommit', { uploadId }, 30_000))['path']);
        if (!path.isAbsolute(stored)) throw new Error('Orca kept the picture nowhere Mozel can name');
        paths.push(stored);
      } catch (error) {
        await socket.call('agentSessionAttachment.uploadAbort', { uploadId }, 10_000).catch(() => undefined);
        throw error;
      }
    }
    return paths;
  }

  /**
   * An image from one of the user's messages, by the name its entry carries, only if the chat's journal named it (an
   * `image-ref` path or address). A local file is read if its first bytes and name say it is an image and it is at most
   * PICTURE_MAX; an inline `data:` image is taken as is; a web address is not fetched. Nothing is cached.
   */
  async image(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null> {
    const ref = this.mirrors.get(threadId)?.orca.pictureOf(name) ?? null;
    if (!ref) return null;
    if (ref.path) return readOrcaPicture(ref.path);
    const inline = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(ref.url ?? '');
    if (!inline || inline[2]!.length > Math.ceil((PICTURE_MAX * 4) / 3) + 4) return null;
    return { mediaType: inline[1]!.toLowerCase(), data: inline[2]! };
  }

  /** Stops the working run (Orca's Stop). */
  async interrupt(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    await this.mutate(socket, id, mirror, 'agentSession.cancel', {});
  }

  /** The user's answer to a request in the turn: an approval (one of Orca's options), a question, or a plan review. */
  async answer(threadId: string, answer: AgentAnswer): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    if (!mirror) throw new Error('This conversation is not open');
    const request = mirror.orca.requestOf(answer.requestId);
    if (!request) throw new Error('That request is no longer open');
    if (request.kind === 'proposal') {
      await this.answerCard(threadId, id, socket, answer);
      return;
    }
    if (request.kind === 'question') {
      const item = mirror.thread.requests.find((one) => one.id === answer.requestId);
      const questions = item?.kind === 'question' ? item.questions : [];
      const answers = questions.map((question) => mirror.orca.answerOf(answer.requestId, question.id, answer.answers?.[question.id] ?? []));
      if (answers.every((one) => one.optionIds.length === 0 && !one.other)) throw new Error('Choose an answer first');
      await this.mutate(socket, id, mirror, 'agentSession.respondToQuestion', { itemId: request.itemId, expectedRevision: request.revision, answers });
      return;
    }
    const choice = answer.choice ?? 'allow';
    const optionId = mirror.orca.optionFor(answer.requestId, choice, answer.option);
    if (!optionId) throw new Error('Orca offers no such answer here');
    await this.mutate(socket, id, mirror, 'agentSession.respondToApproval', { itemId: request.itemId, expectedRevision: request.revision, optionId });
    // Orca takes no words with a refusal: they go as the next message, queued after the working run.
    if (choice === 'deny' && answer.text && answer.text.trim() !== '') await this.send(threadId, { text: answer.text.trim(), steer: false });
  }

  /**
   * A press on a bot's card, done as Orca's own card does it. Create Bot: `bots.create` with the proposal and `fromOffer`
   * (Orca marks the card as taken on the proposing bot, on every device), then Look around off, as for every bot made from
   * Mozel. Import: the answer is claimed on the card (`bots.update` with `offerAnswer`) and told to the bot
   * (`bots.offer.answer`), as Orca's `answerBotOffer` does; Not now does the same with "Dismiss". A claim made first by
   * another window or device is reported; if Orca refuses the send, the claim is released.
   */
  private async answerCard(threadId: string, sessionId: string, socket: OrcaSocket, answer: AgentAnswer): Promise<void> {
    const mirror = this.mirrors.get(threadId);
    const found = mirror?.orca.cardOf(answer.requestId);
    if (!mirror || !found) throw new Error('That card is no longer open');
    const { itemId, card } = found;
    const proposer = this.botsNow?.find((bot) => bot.id === card.botId);
    if (!proposer) throw new Error('The bot that left this card is gone');
    const tell = async (text: string, field: 'sent' | 'dismissed', chosen: string[] = []): Promise<void> => {
      const claim = field === 'sent' ? { cardId: itemId, sent: { chosen }, claim: true } : { cardId: itemId, dismissed: true, claim: true };
      try {
        await socket.call('bots.update', { botId: card.botId, updates: { offerAnswer: claim } }, 20_000);
      } catch (error) {
        if (error instanceof Error && /bot_offer_already_answered/.test(error.message)) throw new Error('This card was answered already, in Orca or on another device', { cause: error });
        throw error;
      }
      let sent = false;
      try {
        sent = obj(await socket.call('bots.offer.answer', { botId: card.botId, sessionId, text }, 30_000))['sent'] !== false;
      } finally {
        if (!sent) await socket.call('bots.update', { botId: card.botId, updates: { offerAnswer: { cardId: itemId, release: field } } }, 20_000).catch(() => undefined);
      }
      if (!sent) throw new Error(`Orca could not tell ${proposer.name} the answer: try again`);
    };
    if (answer.choice === 'deny') {
      await tell(ORCA_DISMISS, 'dismissed');
    } else if (card.type === 'bot') {
      const name = (answer.name ?? card.proposal.name).trim();
      if (name === '') throw new Error('Give the bot a name first');
      if (this.botsNow?.some((bot) => bot.name.trim().toLowerCase() === name.toLowerCase())) throw new Error(`A bot named ${name} exists already: give this one another name`);
      const made = obj(await socket.call('bots.create', createFromOfferFields(card, proposer, name), 60_000));
      const bot = obj(made['bot']);
      // Orca's Look around reads with the user's own GitHub, Slack and Linear tools: it is off for bots made from Mozel.
      if (typeof bot['id'] === 'string' && made['existing'] !== true) await socket.call('bots.update', { botId: bot['id'], updates: { lookAround: { on: false } } }, 20_000).catch(() => undefined);
    } else if (card.type === 'import') {
      const leaveOut = new Set((answer.leaveOut ?? []).filter((index) => Number.isInteger(index) && index >= 0 && index < card.items.length));
      const chosen = card.items.flatMap((item, index) => ((item.group === 'comes' || item.group === 'changed') && !leaveOut.has(index) ? [String(index)] : []));
      if (chosen.length === 0) throw new Error('Nothing is left to import');
      await tell(importAnswerWords(card, leaveOut), 'sent', chosen);
    } else {
      throw new Error('Connecting an account is done in Orca');
    }
    // Orca reports `botsChanged`; the card goes away when the bots are read again, and now for this chat.
    this.deps.botsChanged?.();
  }

  /**
   * What the bar changes: model, effort, agent permissions, plan mode (the chat's options, `agentSession.setOption`).
   * An Orca chat keeps its agent. Orca's way to another agent is "Hand off to agent", which starts a new chat from a
   * transcript (`agentSession.continuationContext`), not a switch in the same chat.
   */
  providerChoices(_threadId: string): AgentProviderChoices {
    return { offered: [], why: 'Orca keeps a chat on its agent: Hand off to agent in Orca starts a new chat' };
  }

  async configure(threadId: string, patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; instance?: string }): Promise<void> {
    if (patch.instance !== undefined) throw new Error('Orca keeps a chat on its agent: hand it off to another agent in Orca');
    const { id, mirror, socket } = this.need(threadId);
    const set = async (key: string, value: string): Promise<void> => {
      const answer = await this.mutate(socket, id, mirror, 'agentSession.setOption', { key, value });
      const options = obj(obj(answer['value'])['options']);
      if (mirror && Object.keys(options).length > 0) this.apply(threadId, mirror, { type: 'settings', ...(typeof options['model'] === 'string' ? { model: options['model'] } : {}), ...(typeof options['effort'] === 'string' ? { effort: options['effort'] } : {}), ...(typeof options['permissionMode'] === 'string' ? { access: ACCESS_OF_ORCA_PERMISSION[options['permissionMode']] ?? 'full' } : {}), ...(typeof options['interactionMode'] === 'string' ? { plan: options['interactionMode'] === 'plan' } : {}) });
    };
    if (patch.access) await set('permissionMode', ORCA_PERMISSION_OF_ACCESS[patch.access]);
    if (patch.plan !== undefined) await set('interactionMode', patch.plan ? 'plan' : 'default');
    if (patch.model) await set('model', patch.model);
    if (patch.effort) await set('effort', patch.effort);
    if (mirror) this.apply(threadId, mirror, { type: 'settings', ...(patch.access ? { access: patch.access } : {}), ...(patch.plan !== undefined ? { plan: patch.plan } : {}), ...(patch.model !== undefined ? { model: patch.model } : {}), ...(patch.effort !== undefined ? { effort: patch.effort } : {}) });
  }

  async rename(threadId: string, title: string): Promise<void> {
    const { id, socket } = this.need(threadId);
    await socket.call('agentSession.rename', { sessionId: id, name: title.trim().slice(0, 4096) || 'New chat' }, 20_000);
    const line = this.lines.get(id);
    if (line) {
      this.agentRows.set(id, { ...(this.agentRows.get(id) ?? {}), title: title.trim() });
      this.rebuildLines();
    }
  }

  /** A page's or a board's chat whose page is gone. */
  shelve(threadId: string): Promise<void> {
    return this.archive(threadId);
  }

  /** Orca's close: the chat leaves Orca's tabs and list but is kept, and can be reopened in Orca. Only Mozel's own asks and a page's chat are put away so. */
  async archive(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    await socket.call('agentSession.close', { sessionId: id }, 20_000);
    mirror?.stop?.();
    this.mirrors.delete(threadId);
    this.agentRows.delete(id);
    this.rebuildLines();
  }

  /** Deletes a chat in Orca for good: a page's or a board's that never asked anything. */
  async remove(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    await socket.call('agentSession.delete', { sessionId: id }, 20_000);
    this.drafts.set(threadId, '');
    mirror?.stop?.();
    this.mirrors.delete(threadId);
    this.agentRows.delete(id);
    this.statusRows.delete(id);
    this.rebuildLines();
  }

  markUnread(threadId: string): Promise<void> {
    const mirror = this.mirrors.get(threadId);
    if (mirror) this.apply(threadId, mirror, { type: 'unseen' });
    return Promise.resolve();
  }

  /**
   * Forks the chat with Orca's own fork (Orca 1.4.284's `agentSession.create` with `forkFrom: { sessionId, throughItemId }`,
   * a `workspace` method for a paired device, fingerprinted over the worktree, the agent and `forkFrom` as Orca's
   * `structuredAgentSessionCreateFingerprint` does), through the last answer of the turn before the one named (all of it
   * when none is named). Orca copies the agent's conversation into a new chat in the same folder and leaves the original
   * unchanged. Its refusals (a working run, an agent that forks only at its latest answer) are reported in its words.
   */
  async fork(threadId: string, turnId: string | null, title?: string): Promise<string> {
    const { id, mirror, socket } = this.need(threadId);
    if (!mirror?.loaded) throw new Error('This conversation is not open');
    if (mirror.fork === 'unsupported') throw new Error('Orca cannot branch this chat’s agent');
    const turns = mirror.thread.turns;
    const upTo = turnId === null ? turns.length : turns.findIndex((turn) => turn.id === turnId);
    if (upTo < 0) throw new Error('That turn is not there any more');
    // The latest earlier turn that answered (Orca's `/compact` and `/clear` are turns of their own with no answer).
    let through: string | null = null;
    for (const turn of turns.slice(0, upTo).filter((one) => one.status !== 'running').reverse()) {
      through = mirror.orca.lastAnswerOf(turn.id);
      if (through) break;
    }
    if (!through) throw new Error('Nothing was said before that message to branch off from');
    const line = this.line(threadId);
    const folder = line?.worktreePath ?? this.projects.get(line?.projectId ?? '')?.root ?? mirror.thread.cwd;
    const sessionId = randomUUID();
    const fields = { worktree: `path:${folder}`, agent: orcaAgentOf(line?.providerInstanceId ?? mirror.agent), forkFrom: { sessionId: id, throughItemId: through } };
    const answer = obj(await socket.call('agentSession.create', { envelope: envelope('agentSession.create', sessionId, fields, null), ...fields }, 120_000));
    if (answer['ok'] === false) throw new Error(refusalWords(obj(answer['refusal'])));
    this.justLaunched.set(sessionId, Date.now());
    const name = (title ?? `${line?.title ?? mirror.thread.title} (branch)`).trim().slice(0, 200) || 'Branch';
    await socket.call('agentSession.rename', { sessionId, name }, 20_000).catch(() => undefined);
    await this.refreshLists(socket, this.generation);
    return orcaThreadId(sessionId);
  }

  seen(threadId: string): Promise<void> {
    const mirror = this.mirrors.get(threadId);
    if (mirror) {
      mirror.viewedAt = Date.now();
      this.apply(threadId, mirror, { type: 'seen' });
    }
    return Promise.resolve();
  }

  draft(threadId: string, text: string, which: 'draft' | 'stash' = 'draft'): void {
    const mirror = this.mirrors.get(threadId);
    if (which === 'draft') this.drafts.set(threadId, text);
    else if (mirror) mirror.stash = text;
  }

  /**
   * Edits, removes or sends now a queued message with Orca's queue verbs (Orca 1.4.284's
   * `agentSession.queuedMessageUpdate`, `queuedMessageDelete`, `queuedMessageSend`, `workspace` methods in their envelope).
   * A change names the body it replaces by Orca's fingerprint (over the body without the sender, as Orca's
   * `queuedMessageBodyFingerprint`), so Orca refuses it if the body changed meanwhile. Send now starts it when idle; while
   * a run works Orca sends it as soon as it can.
   */
  async queued(threadId: string, entry: string, change: { text: string | null } | 'steer'): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const queued = mirror?.orca.queuedOf(entry) ?? null;
    if (!queued) throw new Error('That message is no longer waiting');
    const { messageId, body } = queued;
    if (change === 'steer') await this.mutate(socket, id, mirror, 'agentSession.queuedMessageSend', { messageId });
    else if (change.text === null) await this.mutate(socket, id, mirror, 'agentSession.queuedMessageDelete', { messageId });
    else {
      const answer = await this.mutate(socket, id, mirror, 'agentSession.queuedMessageUpdate', { messageId, expectedBodyFingerprint: queuedBodyFingerprint(id, body), text: change.text.trim() });
      const status = str(obj(answer['value'])['status']);
      if (status === 'changed') throw new Error('That message was changed elsewhere meanwhile: edit it again');
      if (status === 'gone') throw new Error('That message is no longer waiting');
      if (status === 'not-editable') throw new Error('Orca does not let that message be changed');
    }
  }

  turnFiles(): Array<{ path: string; status: string }> {
    return [];
  }

  turnDiff(): Promise<string> {
    return Promise.resolve('');
  }

  whyNot(): string | null {
    if (!this.enabled) return 'Conversations through Orca are off: turn Orca on in Settings › Agents';
    switch (this.stateNow.kind) {
      case 'connected':
        return null;
      case 'needs-pairing':
        return 'Mozel is not paired with Orca: paste an access link in Settings › Agents';
      case 'not-running':
        return 'Orca is not running: open it, and Mozel connects by itself';
      case 'connecting':
        return 'Connecting to Orca: try again in a moment';
      case 'protocol':
        return this.stateNow.said || 'This Orca speaks another protocol than Mozel';
      default:
        return this.stateNow.said ? `Orca: ${this.stateNow.said}` : 'Orca could not be reached';
    }
  }

  /** Orca's agents and models, read in its first worktree (Orca's model list is per agent and folder). */
  private async readCatalog(socket: OrcaSocket, generation: number): Promise<void> {
    try {
      const listed = obj(await socket.call('bots.agentChoices', {}, 20_000))['agents'];
      const agents = (Array.isArray(listed) ? listed.filter((one): one is string => typeof one === 'string' && one !== '') : []).slice(0, 12);
      const first = [...this.worktrees.values()][0];
      const providers: HostProvider[] = [];
      for (const agent of agents) {
        const ask = { agent, ...(first ? { worktree: `id:${first.id}` } : {}) };
        let catalog = obj(await socket.call('agentSession.modelCatalog', ask, 35_000).catch(() => ({})));
        for (let wait = 0; catalog['listingInProgress'] === true && wait < 2; wait += 1) catalog = obj(await socket.call('agentSession.modelCatalog', { ...ask, waitForListing: true }, 35_000).catch(() => ({})));
        if (generation !== this.generation) return;
        const models = (Array.isArray(catalog['models']) ? catalog['models'].map(obj) : [])
          .filter((model) => str(model['id']) !== '')
          .map((model) => ({ id: str(model['id']), name: str(model['label']) || str(model['id']), aliases: str(model['resolvedModel']) && str(model['resolvedModel']) !== str(model['id']) ? [str(model['resolvedModel'])] : [], isDefault: model['isDefault'] === true, efforts: [] }));
        providers.push({ instanceId: agent, name: agentName(agent), models });
      }
      if (generation !== this.generation) return;
      this.catalogNow = { generation, providers, why: providers.length === 0 ? 'Orca lists no agents to begin a chat with' : null };
    } catch (error) {
      if (generation !== this.generation) return;
      this.catalogNow = { generation, providers: [], why: `Orca did not list its agents: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /** What Orca offers a new chat (shared/mozel-ai.ts, `AgentHost.modelCatalog`): its agents and their models. */
  modelCatalog(): HostModelCatalog {
    const why = this.whyNot();
    if (why) return { hostId: this.id, name: this.name, why, providers: [] };
    const now = this.catalogNow?.generation === this.generation ? this.catalogNow : null;
    if (!now) return { hostId: this.id, name: this.name, why: 'Reading Orca’s agents: open the menu again in a moment', providers: [] };
    return { hostId: this.id, name: this.name, why: now.why, providers: now.providers };
  }

  // ----- a new chat --------------------------------------------------------------------------------

  /**
   * A new Orca chat in the named project or the project of the folder (a repository Orca knows), on the chosen agent and
   * model, in the access the user chose (ask for every tool by default; Orca's own default is full access, and Mozel never
   * leaves a chat there unasked). The chat is created without text, its access set, then the text sent.
   */
  async launch(options: HostLaunchOptions): Promise<string> {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? 'Orca is not connected');
    let project = (options.projectId ? this.projects.get(options.projectId) : undefined) ?? (options.root !== undefined ? this.projectOfRoot(options.root) : undefined) ?? null;
    // A chat in no project (a quick chat) goes into Mozel's quick chats' project, created in Orca the first time.
    if (!project && options.projectId === undefined && options.root === undefined && this.deps.scratchDir) project = this.projects.get(await this.ensureScratch()) ?? null;
    if (!project) throw new Error(options.root !== undefined ? 'Orca does not know this folder: add the repository in Orca first' : 'Orca needs a project to begin a chat in');
    const worktree = options.workspace?.type === 'existing_worktree' ? options.workspace.worktreePath : project.root;
    // Mozel's starts use T3's instance ids (`claudeAgent`, `codex`); Orca names them `claude` and `codex`.
    const agent = orcaAgentOf(options.instanceId ?? 'claude');
    const permissionMode = ORCA_PERMISSION_OF_ACCESS[options.access ?? 'supervised'];
    const sessionOptions: Record<string, string> = { permissionMode, ...(options.model ? { model: options.model } : {}) };
    const made = obj(await socket.call('agent.launch', { agent, target: { kind: 'existing', worktree: `path:${worktree}` }, sessionOptions, surface: 'chat', presentation: 'background' }, 120_000));
    const outcome = obj(made['outcome']);
    const sessionId = str(outcome['sessionId']);
    if (sessionId === '') throw new Error(`Orca began no chat${str(obj(made['receipt'])['detail']) ? `: ${str(obj(made['receipt'])['detail'])}` : ''}`);
    const threadId = orcaThreadId(sessionId);
    this.justLaunched.set(sessionId, Date.now());
    // The access and the mode are set again as the chat's own options, since Orca may treat a launch option as a hint only.
    await this.mutate(socket, sessionId, undefined, 'agentSession.setOption', { key: 'permissionMode', value: permissionMode });
    if (options.plan) await this.mutate(socket, sessionId, undefined, 'agentSession.setOption', { key: 'interactionMode', value: 'plan' });
    if (options.title) await socket.call('agentSession.rename', { sessionId, name: options.title.trim().slice(0, 4096) }, 20_000).catch(() => undefined);
    // Orca keeps no context records, so the links to Mozel's context that follow a quick chat's text are left out and the
    // text goes as typed.
    const text = (options.context ? shownWords(options.text) : options.text).trim();
    // The starting images go into the new chat's store first, as any message's do.
    const pictures = await this.upload(socket, sessionId, options.images ?? []);
    if (text !== '' || pictures.length > 0) await this.mutate(socket, sessionId, undefined, 'agentSession.send', { body: messageBody(text, pictures) });
    await this.refreshLists(socket, this.generation);
    return threadId;
  }

  /**
   * Resumes a session an agent's program kept on this Mac as an Orca chat that continues the same conversation, as Orca's
   * own resume does (Orca 1.4.274's `agentSession.create` with `resumeFrom: { providerSessionId }`: identity only, Orca
   * finds the transcript under the agent's home for the named worktree). The new chat's id is the one Mozel chose for its
   * envelope (fingerprint over worktree, agent, resumeFrom). Mozel sends none of the session's content.
   */
  async importSession(session: HostSessionImport): Promise<HostSessionImported> {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? 'Orca is not connected');
    const project = session.roots.map((root) => this.projectOfRoot(root)).find((one) => one !== null) ?? null;
    if (!project) throw new Error('Orca does not know this folder: add the repository in Orca first');
    const sessionId = randomUUID();
    const fields = { worktree: `path:${session.cwd}`, agent: orcaAgentOf(session.program), resumeFrom: { providerSessionId: session.sessionId } };
    const answer = obj(await socket.call('agentSession.create', { envelope: envelope('agentSession.create', sessionId, fields, null), ...fields }, 120_000));
    if (answer['ok'] === false) throw new Error(refusalWords(obj(answer['refusal'])));
    this.justLaunched.set(sessionId, Date.now());
    await this.refreshLists(socket, this.generation);
    return { threadId: orcaThreadId(sessionId), brought: 1 };
  }

  /**
   * Adds a repository on this machine to Orca, as Orca's Add repository does (`repo.add` with `path`, `kind`,
   * `displayName`). A folder Orca already lists is left alone. The lists are read again at once so the project appears.
   */
  async addProject(root: string, title: string): Promise<void> {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? 'Orca is not connected');
    if (this.projectOfRoot(root)) return;
    // Orca's refusal comes back as the call's error, in its words.
    await socket.call('repo.add', { path: root, kind: 'git', displayName: title.trim().slice(0, 80) || path.basename(root) }, 30_000);
    await this.refreshLists(socket, this.generation);
    if (!this.projectOfRoot(root)) throw new Error('Orca did not list the repository it added');
  }

  /**
   * The id of Mozel's quick chats' project in Orca. Orca has no chat without a repository (`agent.launch` names a
   * worktree), so Mozel keeps an empty folder in its profile with one empty commit, made with git plumbing so no user hook
   * runs and no signing is asked, and adds it to Orca once with `repo.add` as "Mozel Quick Chats". Each quick chat is an
   * Orca chat in that project.
   */
  ensureScratch(): Promise<string> {
    const dir = this.deps.scratchDir?.();
    if (!dir) return Promise.reject(new Error('Orca has no chats without a repository: choose a project'));
    const known = this.scratchProject();
    if (known) return Promise.resolve(known.id);
    this.scratchMaking ??= this.makeScratch(dir).finally(() => {
      this.scratchMaking = null;
    });
    return this.scratchMaking;
  }

  private async makeScratch(dir: string): Promise<string> {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? 'Orca is not connected');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const root = await realpath(dir);
    this.scratchRoot = root;
    if (!existsSync(path.join(root, '.git'))) {
      const git = (args: string[]): Promise<string> =>
        new Promise((resolve, reject) =>
          execFile('git', args, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 'Mozel', GIT_AUTHOR_EMAIL: 'quick-chats@mozel.invalid', GIT_COMMITTER_NAME: 'Mozel', GIT_COMMITTER_EMAIL: 'quick-chats@mozel.invalid' } }, (error, stdout, stderr) => (error ? reject(new Error(`git ${args[0]}: ${String(stderr).trim() || error.message}`)) : resolve(String(stdout).trim()))),
        );
      await git(['init', '-q', '-b', 'main']);
      await git(['hash-object', '-t', 'tree', '-w', '/dev/null']);
      const commit = await git(['-c', 'commit.gpgsign=false', 'commit-tree', EMPTY_TREE, '-m', 'Mozel quick chats']);
      await git(['update-ref', 'refs/heads/main', commit]);
    }
    const already = this.projectOfRoot(root);
    if (already) return already.id;
    const added = obj(await socket.call('repo.add', { path: root, kind: 'git', displayName: ORCA_QUICK_CHATS }, 60_000));
    const project = projectOf(added['repo']);
    if (!project) throw new Error('Orca added no project for Mozel’s quick chats');
    await this.refreshLists(socket, this.generation);
    if (!this.projects.has(project.id)) this.projects.set(project.id, project);
    return project.id;
  }

  createFromThread(): Promise<string> {
    return Promise.reject(new Error('Orca has no chats without a repository'));
  }

  shutdown(): void {
    this.enabled = false;
    this.disconnect();
  }

  working(): boolean {
    return [...this.lines.values()].some((line) => runUnderWay(line));
  }

  /**
   * One Orca RPC call over the link's socket for the bots (bots.ts), with the same paired device and grant as every
   * other call. Throws a readable error while Orca is not connected.
   */
  async call(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    const socket = this.socket;
    if (!socket?.open || this.stateNow.kind !== 'connected') throw new Error(this.whyNot() ?? 'Orca is not connected');
    return socket.call(method, params, timeoutMs);
  }

  /**
   * Whether the chat lives outside a project folder: a bot's chat (its Home Chat, other chats, a group member's turn), run
   * in a bot's or group's home (Orca's folder workspaces). Its row in Mozel sits under its bot.
   */
  holdsElsewhere(threadId: string): boolean {
    const id = orcaSessionIdOf(threadId);
    if (!id) return false;
    return this.botSessions.has(id) || str(this.agentRows.get(id)?.['worktreeId']).startsWith('folder:') || id.startsWith('bot-group-member-');
  }

  /**
   * The bots as bots.ts last read them. Each followed chat's cards (for example a new bot proposed by a bot) are
   * re-sent as they stand now: made, answered on another device, or a name taken meanwhile.
   */
  setBots(bots: ReadonlyArray<OrcaBot>): void {
    this.botsNow = bots.map((bot) => ({ id: bot.id, name: bot.name, agent: bot.agent, model: bot.model, access: bot.access, cards: bot.cards ?? { acceptedOffers: [], offerAnswers: [] } }));
    for (const [threadId, mirror] of this.mirrors) {
      if (!mirror.loaded) continue;
      const before = mirror.thread;
      for (const event of mirror.orca.cardsChanged()) this.apply(threadId, mirror, event);
      if (mirror.thread !== before) this.heard(threadId, before, mirror.thread);
    }
  }

  endedElsewhere(threadId: string): boolean {
    return this.botChatsOver.has(orcaSessionIdOf(threadId) ?? '');
  }

  /** The bots' open chats as bots.ts last read them; null while the bots cannot be read. */
  setBotSessions(ids: ReadonlySet<string> | null): void {
    const now = new Set([...(ids ?? []), ...[...this.justLaunched.keys()].filter((id) => this.botSessions.has(id))]);
    if (ids) for (const id of this.botSessions) if (!now.has(id)) this.botChatsOver.add(id);
    for (const id of now) this.botChatsOver.delete(id);
    this.botSessions = now;
  }

  /**
   * A bot's chat Mozel is about to show (just opened, or started by Orca for the bot): kept under its bot and backed by the
   * status feed until Orca's list names it; the lists are read again now.
   */
  async botChatOpened(sessionId: string): Promise<void> {
    // Already held and listed by Orca (a bot's Home Chat pressed again): shown at once without a read.
    const known = this.botSessions.has(sessionId) && this.lines.has(sessionId);
    this.botSessions.add(sessionId);
    if (known) return;
    if (!this.lines.has(sessionId)) this.justLaunched.set(sessionId, Date.now());
    const socket = this.socket;
    if (socket?.open) await this.refreshLists(socket, this.generation);
  }

  /** Orca's worktrees of its repositories, named as its list names them: what a bot may be handed. */
  worktreeChoices(): Array<{ id: string; name: string; project: string }> {
    return [...this.worktrees.values()].map((worktree) => ({ id: worktree.id, name: worktree.displayName || worktree.branch || worktree.path.split('/').at(-1) || worktree.path, project: this.projects.get(worktree.repoId)?.title ?? '' }));
  }
}

/** Orca's upload chunk (`AGENT_SESSION_ATTACHMENT_CHUNK_BYTES`): 384 KiB of bytes, 512 KiB of base64 on the wire. */
export const ORCA_UPLOAD_CHUNK = 384 * 1024;
/** What Send Now does in an Orca chat while a run works (Orca 1.4.284's steer). */
const ORCA_STEER = 'Stop this turn and send it now: the agent answers it next';
/** Shown when an image goes to a chat whose agent does not accept images (`acceptsImages: false`). */
const NO_PICTURES = 'This chat’s agent takes no pictures in Orca: only words go to it';
const PICTURE_ENDING: Readonly<Record<string, string>> ={ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** An upload's appends as Orca takes them (`agentSessionAttachmentAppends`): whole chunks from offset 0; an empty file is one empty append. */
export function uploadAppends(bytes: Buffer): Array<{ offset: number; contentBase64: string }> {
  const out: Array<{ offset: number; contentBase64: string }> = [];
  let offset = 0;
  do {
    out.push({ offset, contentBase64: bytes.subarray(offset, offset + ORCA_UPLOAD_CHUNK).toString('base64') });
    offset += ORCA_UPLOAD_CHUNK;
  } while (offset < bytes.length);
  return out;
}

/**
 * A user message as Orca's composer builds it (`kind: 'message'`, `role: 'user'`): its text if any, then an `image-ref`
 * block per stored image path, and the skills its text names (`skills`).
 */
export function messageBody(text: string, pictures: readonly string[], skills: ReadonlyArray<{ name: string; path: string }> = []): { kind: 'message'; role: 'user'; blocks: Array<{ type: 'text'; text: string } | { type: 'image-ref'; path: string }>; skills?: Array<{ name: string; path: string }> } {
  return { kind: 'message', role: 'user', blocks: [...(text !== '' ? [{ type: 'text' as const, text }] : []), ...pictures.map((one) => ({ type: 'image-ref' as const, path: one }))], ...(skills.length > 0 ? { skills: [...skills] } : {}) };
}

/** The most of a paste file read for the conversation; a longer one shows its head and its full length. */
export const ORCA_PASTE_MAX = 512 * 1024;

/**
 * The text of a long paste Orca keeps as a file in a chat's attachment store (a path `isOrcaAttachmentPath` accepts, a
 * plain file, not a link), cut to ORCA_PASTE_MAX; null if unreadable. Read synchronously because the chat's events are
 * built in one pass, and once per path because the thread keeps it.
 */
export function readOrcaPaste(file: string): string | null {
  if (!isOrcaAttachmentPath(file) || !path.isAbsolute(file)) return null;
  let fd: number | null = null;
  try {
    if (!lstatSync(file).isFile()) return null;
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const bytes = Buffer.alloc(Math.min(size, ORCA_PASTE_MAX));
    const read = readSync(fd, bytes, 0, bytes.length, 0);
    const words = bytes.subarray(0, read).toString('utf8');
    if (words.includes('\u0000')) return null;
    return size > ORCA_PASTE_MAX ? `${words.replace(/[\s\S]$/u, '')}\n… (${size.toLocaleString('en-US')} bytes in all)` : words;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** An image file a chat's journal named: a plain file whose first bytes match the image type its name says, at most PICTURE_MAX. */
export async function readOrcaPicture(file: string): Promise<{ mediaType: string; data: string } | null> {
  if (!path.isAbsolute(file)) return null;
  try {
    const real = await realpath(file);
    const info = await lstat(real);
    if (!info.isFile() || info.size === 0 || info.size > PICTURE_MAX) return null;
    const bytes = await readFile(real);
    const mediaType = pictureType(real, bytes.subarray(0, 16));
    return mediaType ? { mediaType, data: bytes.toString('base64') } : null;
  } catch {
    return null;
  }
}

/** Orca's agent id for the name Mozel's starts use (T3's instance ids): `claudeAgent` is Orca's `claude`. */
function orcaAgentOf(instanceId: string): string {
  if (instanceId === 'claudeAgent' || instanceId.startsWith('claude')) return 'claude';
  if (instanceId.startsWith('codex')) return 'codex';
  return instanceId;
}

/** The agent's display name for Orca's id. */
function agentName(agent: string): string {
  if (agent === 'claude') return 'Claude Code';
  if (agent === 'codex') return 'Codex';
  return agent === '' ? 'Agent' : agent.slice(0, 1).toUpperCase() + agent.slice(1);
}

/** What Orca's `agentSession.options` offers: the models with their efforts, and the conversation commands. */
function catalogOf(options: Json, agent: Json = {}): AgentCatalog {
  const models: AgentModel[] = (Array.isArray(options['models']) ? options['models'].map(obj) : []).map((model) => ({
    id: str(model['id']),
    name: str(model['label'], str(model['id'])),
    says: str(model['description']),
    efforts: (Array.isArray(model['efforts']) ? model['efforts'].map(obj) : []).map((effort) => str(effort['value'])).filter((one) => one !== ''),
  })).filter((model) => model.id !== '');
  const commands = (Array.isArray(options['conversationCommands']) ? options['conversationCommands'] : []).filter((one): one is string => typeof one === 'string').map((name) => ({ name, says: name === 'clear' ? 'Begins a fresh context' : name === 'compact' ? 'Makes the context shorter' : '', hint: '' }));
  // The agent's own commands (`agentSession.commands`' `commands`: `{ name, description?, argumentHint?, kind?, path? }`),
  // split as Orca's composer splits them: a `skill` (with the path its message names) after `$`, the rest after `/`.
  const listed = (Array.isArray(agent['commands']) ? agent['commands'] : []).map(obj).filter((one) => /^[A-Za-z0-9][\w:.-]*$/.test(str(one['name'])));
  const own = listed.filter((one) => one['kind'] !== 'skill' && !commands.some((had) => had.name === one['name'])).map((one) => ({ name: str(one['name']), says: str(one['description']), hint: str(one['argumentHint']) }));
  const skills = listed.filter((one) => one['kind'] === 'skill' && str(one['path']) !== '').map((one) => ({ name: str(one['name']), says: str(one['description']), scope: '' }));
  return { models, commands: [...commands, ...own], skills, modes: [], version: null };
}

/** The skills Orca listed for a chat (`agentSession.commands`), each skill's file by name. */
function skillPathsOf(agent: Json): Map<string, string> {
  return new Map((Array.isArray(agent['commands']) ? agent['commands'] : []).map(obj).filter((one) => one['kind'] === 'skill' && str(one['name']) !== '' && str(one['path']) !== '').map((one) => [str(one['name']), str(one['path'])]));
}

/**
 * The skills a message names (`$name` at the start or after a space, as Orca's composer finds them), with their files,
 * at most 16 (Orca's limit). They go in the message's `skills`, so Orca hands each skill to the agent.
 */
export function skillsNamed(text: string, paths: ReadonlyMap<string, string>): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = [];
  for (const [name, file] of paths) {
    const at = text.indexOf(`$${name}`);
    if (at === -1) continue;
    const after = text[at + name.length + 1] ?? '';
    if ((at === 0 || /\s/.test(text[at - 1] ?? '')) && (after === '' || /\s|[.,;:!?)]/.test(after))) out.push({ name, path: file });
  }
  return out.slice(0, 16);
}
