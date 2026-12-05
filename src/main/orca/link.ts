// The link to Orca (Stably AI's desktop app; docs/SECURITY.md "The link to Orca"): Mozel as one more
// paired client of the user's own Orca, on this machine only, over the sealed WebSocket Orca's runtime listens on at
// 127.0.0.1 (main/orca/client.ts, main/orca/e2ee.ts). It finds Orca (its runtime record in Orca's own data folder), keeps
// Orca's repositories and chats as Mozel's projects and rows (shared/orca-shell.ts), follows the chats open in Mozel (a
// history page, then Orca's push: `agentSession.subscribe`), and carries out what the user presses in Mozel's conversation
// with Orca's own commands, each inside Orca's mutation envelope (shared/orca-wire.ts). Orca holds the chat: what is said
// in either app is in both. Nothing of Orca's settings is changed; a new chat begins in the access the user chose, never
// Orca's own full-access default unasked.
//
// It knows nothing of windows: what it tells goes out through the functions it is given, like the T3 link's.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { heldStatus, type AgentHost, type AgentHostCapabilities, type AgentHostState, type AgentHostStateKind, type HostLaunchOptions, type HostLine, type HostProject, type HostScope, type HostSessionImport, type HostSessionImported, type HostSnoozeTime, type HostView, type PairingWords } from '../../shared/agent-hosts.ts';
import { newThread, pictureType, PICTURE_MAX, reduceThread, summaryOf, type AgentAccess, type AgentAnswer, type AgentCapabilities, type AgentCatalog, type AgentEvent, type AgentModel, type AgentProviderChoices, type AgentThread, type ThreadSummary } from '../../shared/agent.ts';
import type { Task } from '../../shared/tasks.ts';
import { driverOfInstance, summaryOfLine, taskOfLine } from '../../shared/host-kit/rows.ts';
import { lineOf, lineOfStatus, projectOf, worktreeOf, type OrcaWorktree } from '../../shared/orca-shell.ts';
import { isOrcaAttachmentPath, OrcaThread } from '../../shared/orca-thread.ts';
import { createFromOfferFields, importAnswerWords, ORCA_DISMISS, type OrcaCardBot } from '../../shared/orca-cards.ts';
import type { OrcaBot } from '../../shared/orca-bots.ts';
import { ACCESS_OF_ORCA_PERMISSION, envelope, FINGERPRINT_METHOD, ORCA_PERMISSION_OF_ACCESS, ORCA_PRESET, ORCA_PROTOCOL, orcaSessionIdOf, orcaThreadId, queuedBodyFingerprint, readAccessPaste, refusalWords } from '../../shared/orca-wire.ts';
import { OrcaCallError, OrcaSocket, type SocketMaker } from './client.ts';
import type { OrcaCredential, OrcaCredentialStore } from './credential.ts';
import { modelSpansOfOrca, ORCA_USAGE, planOfOrca, usageRecordsOfOrca, type HostTokens } from '../../shared/host-usage.ts';
import { shownWords } from '../../shared/host-context.ts';
import type { AgentUsage } from '../../shared/agent.ts';
import type { HostModelCatalog, HostProvider } from '../../shared/mozel-ai.ts';

export interface OrcaLinkDeps {
  /** Orca's data folder (`~/Library/Application Support/orca`; a test's own), where its runtime record lies. */
  dataDir: () => string;
  credentials: OrcaCredentialStore;
  socket: SocketMaker;
  /** How Mozel names itself to Orca (the account it declares for its messages). */
  label: string;
  version: string;
  stateChanged: (state: AgentHostState) => void;
  listChanged: () => void;
  /** One event of one chat Mozel shows, numbered as the engine's are (`agent:event`). */
  event: (threadId: string, seq: number, event: AgentEvent) => void;
  attention?: (threadId: string, title: string, why: 'request' | 'done' | 'failed') => void;
  /** How long to wait between tries while Orca is not there (tests give less). */
  retryMs?: number;
  /** Each of Orca's client events, as it comes (its bots' notices go to main/orca/bots.ts). */
  clientEvent?: (event: Record<string, unknown>) => void;
  /** The link is connected (true) or no longer (false). */
  connection?: (on: boolean) => void;
  /** Orca said its plans' usage anew: the dashboard reads again. */
  usageChanged?: (what: 'plan' | 'tokens') => void;
  /**
   * Mozel's own folder for the chats it begins in no project (a quick chat), in its profile: Orca has no chat without a
   * repository, so this folder is made a repository and added to Orca once, as its "Mozel Quick Chats" project.
   * Absent (a test's link): a chat in no project is refused.
   */
  scratchDir?: () => string;
  /** A card was answered from Mozel: the bots are read again now (their cards' records changed). */
  botsChanged?: () => void;
}

/** The name Orca shows for Mozel's quick chats' project (`repo.add`'s `displayName`). */
export const ORCA_QUICK_CHATS = 'Mozel Quick Chats';
/** Git's empty tree: the one commit of the quick chats' repository holds nothing. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown, fallback = ''): string => (typeof value === 'string' && value !== '' ? value : fallback);

interface Mirror {
  orca: OrcaThread;
  thread: AgentThread;
  seq: number;
  stop: (() => void) | null;
  loaded: boolean;
  draft: string;
  stash: string;
  viewedAt: number;
  /** What `agentSession.options` said of the chat (its models, its current settings), read once per connection. */
  catalog: AgentCatalog | null;
  /** Whether the chat's agent takes pictures (`agentSession.options`' `acceptsImages`); null until Orca said. */
  images: boolean | null;
  /** Whether Orca can branch the chat (`agentSession.options`' `forkSupport`, 'unsupported' where not); null until Orca said. */
  fork: string | null;
  /** The agent's skills Orca listed, each one's file by its name (what a message's `skills` names). */
  skills: Map<string, string>;
  agent: string;
  /** What Orca still runs after the turn ended (sub-agents, background shells), as Mozel last showed it; null: none. */
  held?: string | null;
}

const ENDED = new Set(['completed', 'interrupted', 'failed', 'cancelled']);
const FOLLOWED_MAX = 16;
/** Orca's lists are read again this often while connected (its status feed says when a chat changes; this catches the rest). */
const LISTS_EVERY_MS = 20_000;
/** Orca's rate limits are read again this often while connected (Orca itself polls its providers every 15 minutes). */
const PLANS_EVERY_MS = 5 * 60_000;
/** The one scope a paired device of Orca's holds, said in Settings; desktop control is never asked for. */
export const ORCA_SCOPE_LIST: ReadonlyArray<HostScope> = [{ scope: 'workspace', name: 'Chats and projects', says: 'Orca’s repositories, worktrees and chats on this Mac: reading them, sending, answering, stopping, renaming, closing. Not desktop control.' }];

export class OrcaLink implements AgentHost {
  readonly id = 'orca' as const;
  readonly name = 'Orca';
  private readonly deps: OrcaLinkDeps;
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
  /** Orca's list rows (`agent.list`) and its status feed's summaries, by session; the lines are made of both. */
  private readonly agentRows = new Map<string, Rec>();
  private readonly statusRows = new Map<string, Rec>();
  private lines = new Map<string, HostLine>();
  private readonly mirrors = new Map<string, Mirror>();
  private stops: Array<() => void> = [];
  private listsTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  /** Orca's rate limits as `accounts.list` last said them on this connection. */
  private rateLimits: unknown = null;
  /** Orca's usage analytics as last read, shared for a minute by every token widget. */
  private analytics: { at: number; covered: string; read: Promise<HostTokens> } | null = null;
  private capabilitiesSaid: string[] = [];
  /** Chats begun from Mozel and not yet in Orca's list, by session id: when each was begun. */
  private readonly justLaunched = new Map<string, number>();
  /**
   * Orca's agents and their models, as its own pickers list them (`bots.agentChoices`, `agentSession.modelCatalog`), read
   * once a connection, so that a new chat in an Orca project offers Orca's agents. Null until read.
   */
  private catalogNow: { generation: number; providers: HostProvider[]; why: string | null } | null = null;
  /** The bots' chats (main/orca/bots.ts): their rows stand under their bot, not in a project's folder. */
  private botSessions = new Set<string>();
  /** The bots as far as the cards in their chats go (shared/orca-cards.ts); null until main/orca/bots.ts read them. */
  private botsNow: OrcaCardBot[] | null = null;
  /** The quick chats' folder as Orca knows it (its real path), once it is there; and its making, while under way. */
  private scratchRoot: string | null = null;
  private scratchMaking: Promise<string> | null = null;

  constructor(deps: OrcaLinkDeps) {
    this.deps = deps;
  }

  // ----- the host (shared/agent-hosts.ts) ----------------------------------------------------------

  /** What Orca 1.4.271 offers of the hosts' verbs. */
  capabilities(): AgentHostCapabilities {
    return {
      pairing: 'link',
      scopes: true,
      queue: true,
      steer: true,
      projects: true,
      scratch: this.deps.scratchDir !== undefined,
      worktree: false,
      settle: false,
      snooze: false,
      pin: false,
      archive: true,
      delete: true,
      fork: true,
      markUnread: false,
      rename: true,
      autoSettle: false,
      plan: true,
      model: true,
      effort: true,
      access: true,
      search: false,
      openApp: true,
    };
  }

  scopesAsked(): HostScope[] {
    return [...ORCA_SCOPE_LIST];
  }

  pairingWords(): PairingWords {
    return {
      hint: 'The link keeps working until you revoke it in Orca (Share this computer › Active links). Mozel keeps it sealed in the Keychain and talks to Orca on this Mac only; a link made for another device is refused.',
      placeholder: 'Paste the access link, orca://pair?code=…',
      // Orca 1.4.274's own words (its Settings: Remote Orca Servers, RuntimePairingUrlGenerator). Orca has no one-press
      // pairing Mozel may use: an offer made over its command line opens Orca to the network (docs/SECURITY.md).
      steps: ['In Orca, open Settings › Remote Orca Servers.', 'Under Share this computer, choose This computer as who will open the link, then press Create link.', 'Press the copy button beside Access link, then paste it here.'],
      quick: null,
    };
  }

  /** Orca's desktop app on this Mac (its bundle id); false where it is not installed. */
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
      for (const mirror of this.mirrors.values()) mirror.stop?.();
      this.mirrors.clear();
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
    socket?.close();
    for (const mirror of this.mirrors.values()) mirror.stop = null;
    if (socket) this.deps.connection?.(false);
  }

  /** Orca's record of its runtime (`orca-runtime.json`): whether it runs, and where its socket listens on this machine. */
  private async readRuntime(): Promise<{ pid: number | null; port: number | null } | null> {
    const raw = await readFile(path.join(this.deps.dataDir(), 'orca-runtime.json'), 'utf8').catch(() => null);
    if (raw === null) return null;
    try {
      // Only the transports and the pid are read; the owner token in the same file is Orca's own, never Mozel's.
      const meta = rec(JSON.parse(raw));
      const transports = Array.isArray(meta['transports']) ? meta['transports'].map(rec) : [];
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
    this.connecting ??= this.connectOnce().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connectOnce(): Promise<void> {
    if (!this.enabled || this.socket?.open) return;
    // A shutdown, a switch to off or a new pairing while the credential or Orca's record is read (each disconnects, which
    // moves the generation on) ends this connect: before this check it went on, opened a socket and stood connected
    // while off, its socket keeping the process alive.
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
    // Orca may listen on another port than at the pairing (its default taken by another program): its record says which.
    const endpoint = runtime.port ? `ws://127.0.0.1:${runtime.port}` : credential.link.endpoint;
    this.setState('connecting');
    const generation = (this.generation += 1);
    const socket = new OrcaSocket(endpoint, credential.link.publicKeyB64, credential.link.deviceToken, this.deps.socket, (why) => this.lost(generation, why));
    this.socket = socket;
    try {
      await socket.opened();
      const status = rec(await socket.call('status.get', {}, 15_000));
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
      // Orca names the device's messages by the account it declares: Mozel, on this Mac (never the user's own name).
      await socket.call('host.declareAccount', { account: { id: `mozel:${credential.deviceId ?? credential.link.pairedDeviceId ?? 'device'}`.slice(0, 128), name: this.deps.label.slice(0, 80), computer: os.hostname().slice(0, 64) } }, 10_000).catch(() => undefined);
      this.retryDelay = 0;
      await this.follow(socket, generation);
      if (generation !== this.generation) return;
      this.setState('connected');
      this.deps.connection?.(true);
    } catch (error) {
      if (generation !== this.generation) return;
      this.socket?.close();
      this.socket = null;
      const code = error instanceof OrcaCallError ? error.code : '';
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

  /** Pairs with the access link the user pasted: its token becomes Mozel's device credential, sealed. */
  async pairWith(text: string): Promise<void> {
    const paste = readAccessPaste(text);
    if (!paste.ok) throw new Error(paste.why);
    const link = paste.link;
    const credential: OrcaCredential = { link, deviceId: link.pairedDeviceId, pairedAt: Date.now() };
    await this.deps.credentials.write(credential);
    this.disconnect();
    // A connect already under way (a retry, a wake) began with the old credential: it ends first (its socket is no longer
    // the link's), and the new one begins after it with the link just pasted.
    await this.connecting?.catch(() => undefined);
    this.credential = credential;
    this.enabled = true;
    this.retryDelay = 0;
    await this.connect();
    const kind = this.stateNow.kind;
    if (kind === 'needs-pairing' || kind === 'error' || kind === 'protocol') throw new Error(this.stateNow.said || 'Orca did not take the link');
  }

  /** Forgets Mozel's credential (Orca's Runtime access grants still list the device until it is revoked there). */
  async forget(): Promise<void> {
    this.disconnect();
    this.credential = null;
    await this.deps.credentials.write(null);
    this.projects.clear();
    this.worktrees.clear();
    this.agentRows.clear();
    this.statusRows.clear();
    this.lines.clear();
    this.mirrors.clear();
    this.setState(this.enabled ? 'needs-pairing' : 'off');
    this.deps.listChanged();
  }

  // ----- the lists ---------------------------------------------------------------------------------

  private async follow(socket: OrcaSocket, generation: number): Promise<void> {
    await this.refreshLists(socket, generation);
    // Orca's status feed: every chat's projected status, pushed as it changes (the list is read again at each change).
    // The link is connected once the first snapshot has come (or 5 s have passed), so the lines stand whole from the start.
    let gotSnapshot: () => void = () => undefined;
    const firstSnapshot = new Promise<void>((resolve) => {
      gotSnapshot = resolve;
    });
    const status = socket.stream(
      'agentSession.subscribeStatus',
      undefined,
      (event) => {
        if (generation !== this.generation) return;
        const e = rec(event);
        if (e['type'] === 'snapshot') {
          gotSnapshot();
          this.statusRows.clear();
          for (const session of Array.isArray(e['sessions']) ? e['sessions'].map(rec) : []) if (str(session['sessionId'])) this.statusRows.set(str(session['sessionId']), session);
          for (const named of Array.isArray(e['conversationNames']) ? e['conversationNames'].map(rec) : []) {
            const row = this.statusRows.get(str(named['sessionId']));
            if (row && typeof named['conversationName'] === 'string') this.statusRows.set(str(named['sessionId']), { ...row, conversationName: named['conversationName'] });
          }
          this.rebuildLines();
        } else if (e['type'] === 'status') {
          const session = rec(e['session']);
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
        if (rec(event)['type'] === 'ready') return;
        this.deps.clientEvent?.(rec(event));
        // A bot's notice is the bots' (main/orca/bots.ts); the lists are read again for the rest (a chat of a bot's stands
        // in Orca's list too, and is read with it on its own status).
        if (rec(event)['type'] !== 'botsChanged') this.scheduleRefresh(socket, generation);
      },
      () => ({ method: 'runtime.clientEvents.unsubscribe', params: {} }),
    );
    this.stops.push(events.stop);
    this.listsTimer = setInterval(() => void this.refreshLists(socket, generation), LISTS_EVERY_MS);
    this.listsTimer.unref?.();
    // The plans' usage as Orca keeps it: now, and every five minutes while this connection lasts.
    void this.readRateLimits(socket, generation);
    void this.readCatalog(socket, generation);
    const plans = setInterval(() => {
      if (generation !== this.generation) clearInterval(plans);
      else void this.readRateLimits(socket, generation);
    }, PLANS_EVERY_MS);
    plans.unref?.();
    await Promise.race([firstSnapshot, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    for (const [threadId, mirror] of this.mirrors) {
      mirror.stop = null;
      this.subscribe(threadId, mirror);
    }
  }

  private scheduleRefresh(socket: OrcaSocket, generation: number): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshLists(socket, generation);
    }, 300);
    this.refreshTimer.unref?.();
  }

  /** Orca's repositories, their worktrees and its chats, read whole. */
  private async refreshLists(socket: OrcaSocket, generation: number): Promise<void> {
    try {
      const [repos, worktrees, agents] = await Promise.all([socket.call('repo.list', {}, 20_000), socket.call('worktree.list', {}, 20_000), socket.call('agent.list', {}, 20_000)]);
      if (generation !== this.generation) return;
      this.projects.clear();
      for (const raw of Array.isArray(rec(repos)['repos']) ? (rec(repos)['repos'] as unknown[]) : []) {
        const project = projectOf(raw);
        if (project) this.projects.set(project.id, project);
      }
      this.worktrees.clear();
      for (const raw of Array.isArray(rec(worktrees)['worktrees']) ? (rec(worktrees)['worktrees'] as unknown[]) : []) {
        const worktree = worktreeOf(raw);
        if (worktree) this.worktrees.set(worktree.id, worktree);
      }
      this.agentRows.clear();
      for (const raw of Array.isArray(rec(agents)['agents']) ? (rec(agents)['agents'] as unknown[]).map(rec) : []) {
        const id = str(raw['orcaSessionId']) || str(raw['sessionId']);
        if (id && str(raw['kind'], 'chat') === 'chat') this.agentRows.set(id, raw);
      }
      this.rebuildLines();
    } catch (error) {
      if (generation !== this.generation) return;
      console.warn('[orca] the lists could not be read:', error instanceof Error ? error.message : error);
    }
  }

  /** The lines: Orca's list says which chats stand (a closed one leaves it); its status feed says how each stands now. */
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
    // A chat Mozel launched a moment ago stands before Orca's list names it (its status feed knows it first).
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
      // (Not while Orca still runs what the turn left: done when that ends.)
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

  /** Mozel's quick chats' project in Orca, where Orca knows it: its folder in Mozel's profile, made and added once. */
  scratchProject(): HostProject | null {
    const root = this.scratchRootNow();
    return root ? this.projectOfRoot(root) : null;
  }

  isScratch(threadId: string): boolean {
    const scratch = this.scratchProject();
    return scratch !== null && this.line(threadId)?.projectId === scratch.id;
  }

  /** The quick chats' folder by its real path (as it is given to Orca), once it exists; none without the folder. */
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

  summaries(): ThreadSummary[] {
    return this.threads().map((line) => {
      const mirror = this.mirrors.get(line.threadId);
      const cwd = line.worktreePath ?? line.root;
      // Orca's own preset on every row: the row facts' default is T3 Code's, which would name T3 in Orca's git panel.
      if (!mirror?.loaded) return { ...summaryOfLine(line, cwd), presetId: ORCA_PRESET };
      const summary = summaryOf(mirror.thread);
      // What it runs on, as the sidebar's host sections say it: the model the chat reports, else the list's.
      return { ...summary, title: line.title, updatedAt: Math.max(summary.updatedAt, line.updatedAt), runsOn: { agent: line.providerInstanceId, model: mirror.thread.model ?? line.model } };
    });
  }

  tasks(tabOf: (threadId: string) => string | null): Task[] {
    return this.threads().map((line) => ({ ...taskOfLine({ ...line, threadId: line.threadId }, line.project, tabOf(line.threadId)), presetId: ORCA_PRESET }));
  }

  archivedOf(): Array<{ threadId: string; title: string; at: number }> {
    return [];
  }

  facts(threadId: string): AgentThread | undefined {
    const mirror = this.mirrors.get(threadId);
    if (mirror?.loaded) return mirror.thread;
    const line = this.line(threadId);
    if (!line) return undefined;
    const now = Date.now();
    const thread = this.placeholder(line);
    const working = line.activity !== null && !ENDED.has(line.activity);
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
    // A bot's chat just opened stands before Orca's list names it: a line of its own until then.
    const line = id ? (this.lines.get(id) ?? (this.botSessions.has(id) ? (lineOf({ orcaSessionId: id, kind: 'chat', agent: 'claude', title: 'Chat' }, this.worktrees) ?? undefined) : undefined)) : undefined;
    let mirror = this.mirrors.get(threadId);
    if (!mirror) {
      if (!line) return null;
      mirror = { orca: new OrcaThread({ readPaste: readOrcaPaste, bots: () => this.botsNow }), thread: this.placeholder(line), seq: 0, stop: null, loaded: false, draft: '', stash: '', viewedAt: Date.now(), catalog: null, images: null, fork: null, skills: new Map(), agent: line.providerInstanceId };
      this.mirrors.set(threadId, mirror);
      this.trim();
    }
    mirror.viewedAt = Date.now();
    if (!mirror.stop) this.subscribe(threadId, mirror);
    const agent = line?.providerInstanceId ?? mirror.agent;
    return { thread: { ...mirror.thread, draft: mirror.draft, stash: mirror.stash }, seq: mirror.seq, capabilities: this.capabilitiesOf(mirror), catalog: mirror.catalog ?? { models: [], commands: [], skills: [], modes: [], version: null }, agent: `${agentName(agent)} · Orca` };
  }

  thread(threadId: string): AgentThread | undefined {
    return this.mirrors.get(threadId)?.thread;
  }

  private trim(): void {
    if (this.mirrors.size <= FOLLOWED_MAX) return;
    const idle = [...this.mirrors.entries()].filter(([, mirror]) => mirror.thread.status === 'idle' || mirror.thread.status === 'failed').sort((a, b) => a[1].viewedAt - b[1].viewedAt);
    for (const [threadId, mirror] of idle.slice(0, this.mirrors.size - FOLLOWED_MAX)) {
      mirror.stop?.();
      this.mirrors.delete(threadId);
    }
  }

  private capabilitiesOf(mirror?: Mirror): AgentCapabilities {
    // While a turn runs Orca queues a message (`queue-if-active`, Return) or takes it at once (its steer: in Orca 1.4.284
    // the run is stopped and the message is the next turn); it takes no words with a refusal
    // (they go as the next message). Pictures go as a paired device's do: uploaded into the chat's attachment store, then
    // named by the message (`image-ref`), wherever the chat's agent takes them (`acceptsImages`; until Orca said, it may).
    // A branch is Orca's fork of a chat (`agentSession.create` with `forkFrom`) where Orca says the agent can be branched.
    return { steer: true, steerSays: ORCA_STEER, images: mirror?.images !== false, ...(mirror?.images === false ? { noImages: NO_PICTURES } : {}), rewind: false, plan: true, access: ['supervised', 'accept-edits', 'auto', 'full'], refusalWords: false, fork: mirror?.fork != null && mirror.fork !== 'unsupported', followUp: 'queue' };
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
          const options = rec(await socket.call('agentSession.options', { sessionId: id }, 20_000).catch(() => ({})));
          // The agent's own commands and skills, as Orca's composer offers them after `/` and `$` (`agentSession.commands`).
          const commands = rec(await socket.call('agentSession.commands', { sessionId: id }, 20_000).catch(() => ({})));
          if (generation !== this.generation || this.mirrors.get(threadId) !== mirror || stopped) return;
          mirror.catalog = catalogOf(options, commands);
          mirror.skills = skillPathsOf(commands);
          if (typeof options['acceptsImages'] === 'boolean') mirror.images = options['acceptsImages'];
          if (typeof options['forkSupport'] === 'string') mirror.fork = options['forkSupport'];
          const current = rec(options['current']);
          const settings: Extract<AgentEvent, { type: 'settings' }> = { type: 'settings' };
          if (typeof current['model'] === 'string') settings.model = current['model'];
          if (typeof current['effort'] === 'string') settings.effort = current['effort'];
          if (typeof current['permissionMode'] === 'string') settings.access = ACCESS_OF_ORCA_PERMISSION[current['permissionMode']] ?? 'full';
          if (typeof current['interactionMode'] === 'string') settings.plan = current['interactionMode'] === 'plan';
          if (Object.keys(settings).length > 1) this.applyQuiet(mirror, settings);
        }
        const tail = await socket.call('agentSession.history', { sessionId: id, direction: 'tail', limit: 200 }, 30_000);
        if (generation !== this.generation || this.mirrors.get(threadId) !== mirror || stopped) return;
        this.rebuild(threadId, mirror, mirror.orca.reset(tail));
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
        void stream.ended.then((exit) => {
          if (generation !== this.generation || this.mirrors.get(threadId) !== mirror) return;
          if (exit.error === 'Stopped') return;
          // Orca ended the stream (the chat was closed or deleted there, or the socket went): followed again when it is seen
          // next, and the list read again now (a closed chat leaves it).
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

  /** The chat made anew from Orca's page: what the page holds is no longer what main holds, so it reads it again. */
  private rebuild(threadId: string, mirror: Mirror, events: AgentEvent[]): void {
    const line = this.line(threadId);
    let thread = line ? this.placeholder(line) : { ...mirror.thread, entries: [], turns: [], requests: [], queue: [], todos: [] };
    thread = { ...thread, model: mirror.thread.model ?? thread.model, effort: mirror.thread.effort, access: mirror.thread.access, plan: mirror.thread.plan };
    const now = Date.now();
    for (const event of events) thread = reduceThread(thread, event, now);
    // What ended after the user last had the chat in front is unread; the rest was seen.
    const unseen = mirror.orca.lastEnded !== null && mirror.orca.lastEnded > mirror.viewedAt;
    thread = reduceThread(thread, { type: unseen ? 'unseen' : 'seen' }, now);
    mirror.thread = thread;
  }

  private tellAgain(threadId: string, mirror: Mirror): void {
    // A number skipped: the page's own copy reads the whole thread again.
    mirror.seq += 2;
    this.deps.event(threadId, mirror.seq, { type: 'background', tasks: [] });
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

  /** The followed chat works while Orca runs what its turn left (its status feed's `children`), in words of its kind. */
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
    // (Done waits while Orca still runs what the turn left: `hold` says it when that ends.)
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

  /** The session's fence for an envelope: the followed chat's, else read from a page now. */
  private async fence(socket: OrcaSocket, id: string, mirror: Mirror | undefined): Promise<number | null> {
    if (mirror?.loaded && mirror.orca.fence !== null) return mirror.orca.fence;
    const tail = rec(await socket.call('agentSession.history', { sessionId: id, direction: 'tail', limit: 1 }, 20_000));
    const page = rec(tail['page']);
    return typeof page['fence'] === 'number' ? page['fence'] : typeof tail['fence'] === 'number' ? tail['fence'] : null;
  }

  /**
   * One mutation of a chat inside Orca's envelope: the fields fingerprinted as Orca hashes them; a refusal thrown in
   * Orca's words. A stale fence (another client wrote meanwhile) is read again once and the mutation sent again.
   */
  private async mutate(socket: OrcaSocket, id: string, mirror: Mirror | undefined, method: string, fields: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Rec> {
    const fingerprintMethod = FINGERPRINT_METHOD[method] ?? method;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const fence = await this.fence(socket, id, mirror);
      const answer = rec(await socket.call(method, { envelope: envelope(fingerprintMethod, id, fields, fence), ...fields, ...extra }, 60_000));
      if (answer['ok'] !== false) {
        if (typeof answer['fence'] === 'number' && mirror) mirror.orca.fence = answer['fence'];
        return answer;
      }
      const refusal = rec(answer['refusal']);
      const reason = str(rec(refusal['details'])['reason']);
      if (attempt === 0 && /fence|stale|conflict/i.test(`${str(refusal['code'])} ${reason}`) && mirror) {
        mirror.orca.fence = null;
        continue;
      }
      throw new Error(refusalWords(refusal));
    }
    throw new Error('Orca refused it twice');
  }

  /** A message of the user's: a new turn at rest; while a run works, queued after it, or steered into it on Send Now. */
  async send(threadId: string, message: { text: string; steer: boolean; images?: ReadonlyArray<{ mediaType: string; data: string }>; context?: unknown; fresh?: boolean }): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const text = message.text.trim();
    const images = message.images ?? [];
    if (text === '' && images.length === 0) throw new Error('Nothing to send');
    // `/compact` (with what to keep, if anything) is Orca's own command on the chat's context, not words for the agent.
    const compact = images.length === 0 ? /^\/compact(?:\s+([\s\S]+))?$/.exec(text) : null;
    if (compact) {
      await this.conversationCommand(threadId, 'compact', compact[1]?.trim());
      if (mirror) mirror.draft = '';
      return;
    }
    if (images.length > 0 && mirror?.images === false) throw new Error(NO_PICTURES);
    const body = messageBody(text, await this.upload(socket, id, images), skillsNamed(text, mirror?.skills ?? new Map()));
    // While a run works: after it (`queue-if-active`, Return), or into it (no `delivery`: Orca's steer, its composer's other
    // way, `deliveryMode: 'steer'` in its send admission; Send Now, ⌘Return).
    const fields: Record<string, unknown> = this.active(threadId, mirror) && !message.steer ? { body, delivery: 'queue-if-active' } : { body };
    await this.mutate(socket, id, mirror, 'agentSession.send', fields);
    if (mirror) mirror.draft = '';
  }

  /**
   * Whether the chat is at work: by the followed chat's journal; a chat not followed yet (just opened: a bot's Home Chat
   * asked from its page while its first-run turn runs) by Orca's status feed. A plain send to a chat at work interrupts its
   * run in Orca 1.4.274 ("Interrupted after 0s"), so what goes then waits its turn.
   */
  private active(threadId: string, mirror: Mirror | undefined): boolean {
    const listed = this.line(threadId);
    return mirror?.loaded ? mirror.orca.activeTurn() !== null : (listed?.activity ?? null) !== null || (listed?.pending ?? null) !== null;
  }

  /**
   * Orca's own commands on a chat's context (Orca 1.4.284's `agentSession.conversationCommand`: `clear` or `compact`, a
   * `workspace` method on its list for a paired device), in their envelope, as its composer sends `/clear` and `/compact`:
   * after the run at work when one works (`queue-if-active`), and `/compact` with what to keep where the words are given.
   * Orca says which the chat's agent has (`agentSession.options`' `conversationCommands`); one it has not is said so.
   */
  async conversationCommand(threadId: string, command: 'clear' | 'compact', instructions?: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const offered = mirror?.catalog?.commands.map((one) => one.name) ?? null;
    if (offered !== null && !offered.includes(command)) throw new Error(`Orca has no /${command} for this chat’s agent`);
    const fields: Record<string, unknown> = { command, ...(command === 'compact' && instructions ? { instructions } : {}), ...(this.active(threadId, mirror) ? { delivery: 'queue-if-active' } : {}) };
    const answer = await this.mutate(socket, id, mirror, 'agentSession.conversationCommand', fields);
    // An older Orca began a cleared chat as a new one: it is listed under its new id, and the lists are read again.
    if (str(rec(answer['value'])['replacementSessionId']) !== '') this.scheduleRefresh(socket, this.generation);
  }

  /**
   * Pictures that go with a message, put into the chat's attachment store first as Orca's own paired clients put them
   * (Orca 1.4.284's `agentSessionAttachment.uploadStart` / `uploadAppend` / `uploadCommit`, `workspace` methods on its list
   * for a paired device; read from its bundled `agent-session-attachment-upload` and `structured-agent-session-attachments`):
   * a name as Orca gives a pasted picture (`orca-paste-<ms>-<uuid>.<ext>`, which its chat reads as "Pasted image"), the
   * bytes in chunks of Orca's size from offset 0, then the commit, whose answer is the stored file's path. A failure
   * aborts the upload (Orca forgets the part) and is said in Orca's words. The paths, in order.
   */
  private async upload(socket: OrcaSocket, sessionId: string, images: ReadonlyArray<{ mediaType: string; data: string }>): Promise<string[]> {
    const paths: string[] = [];
    for (const image of images) {
      const bytes = Buffer.from(image.data, 'base64');
      const name = `orca-paste-${Date.now()}-${randomUUID()}.${PICTURE_ENDING[image.mediaType] ?? 'png'}`;
      const uploadId = str(rec(await socket.call('agentSessionAttachment.uploadStart', { sessionId, name, byteLength: bytes.length }, 30_000))['uploadId']);
      if (uploadId === '') throw new Error('Orca did not take the picture');
      try {
        for (const append of uploadAppends(bytes)) await socket.call('agentSessionAttachment.uploadAppend', { uploadId, ...append }, 60_000);
        const stored = str(rec(await socket.call('agentSessionAttachment.uploadCommit', { uploadId }, 30_000))['path']);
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
   * A picture of one of the user's messages, by the name its entry carries: only one the chat's journal named (an
   * `image-ref`'s path or address). A file of this machine is read when it is a picture by its first bytes and name and no
   * larger than PICTURE_MAX; an inline `data:` picture is taken as it is; a web address is not fetched. Nothing is kept.
   */
  async image(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null> {
    const ref = this.mirrors.get(threadId)?.orca.pictureOf(name) ?? null;
    if (!ref) return null;
    if (ref.path) return readOrcaPicture(ref.path);
    const inline = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(ref.url ?? '');
    if (!inline || inline[2]!.length > Math.ceil((PICTURE_MAX * 4) / 3) + 4) return null;
    return { mediaType: inline[1]!.toLowerCase(), data: inline[2]! };
  }

  /** Stops the run at work (Orca's Stop). */
  async interrupt(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    await this.mutate(socket, id, mirror, 'agentSession.cancel', {});
  }

  /** The user's answer to a request in the turn: an approval (one of Orca's options), a question, a plan review. */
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
    // Orca takes no words with a refusal: they go as the next message (queued after the run at work).
    if (choice === 'deny' && answer.text && answer.text.trim() !== '') await this.send(threadId, { text: answer.text.trim(), steer: false });
  }

  /**
   * A press on a bot's card, as Orca's own card does it. Create Bot: Orca's `bots.create` with the
   * proposal and `fromOffer` (Orca notes the card as taken on the proposing bot, so every device shows it made), then Look
   * around off, as for every bot made from Mozel. Import: the answer claimed on the card (`bots.update` with `offerAnswer`)
   * and told to the bot (`bots.offer.answer`), as Orca's `answerBotOffer` does; Not now the same with Orca's "Dismiss".
   * A claim another window or device made first is said so; a send Orca refused gives the claim back.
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
        sent = rec(await socket.call('bots.offer.answer', { botId: card.botId, sessionId, text }, 30_000))['sent'] !== false;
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
      const made = rec(await socket.call('bots.create', createFromOfferFields(card, proposer, name), 60_000));
      const bot = rec(made['bot']);
      // Orca's Look around reads with the user's own GitHub, Slack and Linear tools: off, as for a bot made from Mozel.
      if (typeof bot['id'] === 'string' && made['existing'] !== true) await socket.call('bots.update', { botId: bot['id'], updates: { lookAround: { on: false } } }, 20_000).catch(() => undefined);
    } else if (card.type === 'import') {
      const leaveOut = new Set((answer.leaveOut ?? []).filter((index) => Number.isInteger(index) && index >= 0 && index < card.items.length));
      const chosen = card.items.flatMap((item, index) => ((item.group === 'comes' || item.group === 'changed') && !leaveOut.has(index) ? [String(index)] : []));
      if (chosen.length === 0) throw new Error('Nothing is left to import');
      await tell(importAnswerWords(card, leaveOut), 'sent', chosen);
    } else {
      throw new Error('Connecting an account is done in Orca');
    }
    // Orca says the bots changed (`botsChanged`); the card is taken away when they are read again, and now for this chat.
    this.deps.botsChanged?.();
  }

  /**
   * What the bar changes: the model, its effort, what the agent may do, whether it plans (Orca's options of the chat).
   * A chat of Orca's keeps its agent: its options (`agentSession.setOption`) are the model, effort, permissions and plan of
   * that agent, and Orca's own way to another agent is "Hand off to agent", which starts a new chat from a transcript
   * ("original stays unchanged": `agentSession.continuationContext`), not a switch in the same chat.
   */
  providerChoices(_threadId: string): AgentProviderChoices {
    return { offered: [], why: 'Orca keeps a chat on its agent: Hand off to agent in Orca starts a new chat' };
  }

  async configure(threadId: string, patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; instance?: string }): Promise<void> {
    if (patch.instance !== undefined) throw new Error('Orca keeps a chat on its agent: hand it off to another agent in Orca');
    const { id, mirror, socket } = this.need(threadId);
    const set = async (key: string, value: string): Promise<void> => {
      const answer = await this.mutate(socket, id, mirror, 'agentSession.setOption', { key, value });
      const options = rec(rec(answer['value'])['options']);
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

  settle(): Promise<void> {
    return Promise.reject(new Error('Orca has no settled chats: close the chat instead (Orca keeps it), or do this in Orca'));
  }

  /** Mozel's archive is Orca's close: the chat leaves Orca's tabs and list and is kept; it comes back in Orca. */
  async archive(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    await socket.call('agentSession.close', { sessionId: id }, 20_000);
    mirror?.stop?.();
    this.mirrors.delete(threadId);
    this.agentRows.delete(id);
    this.rebuildLines();
  }

  unarchive(): Promise<void> {
    return Promise.reject(new Error('Orca lists its closed chats in its own window: open it there'));
  }

  /** Gone for good from Orca (its Delete): asked first by the caller, in Mozel's own question. */
  async remove(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    await socket.call('agentSession.delete', { sessionId: id }, 20_000);
    mirror?.stop?.();
    this.mirrors.delete(threadId);
    this.agentRows.delete(id);
    this.statusRows.delete(id);
    this.rebuildLines();
  }

  snooze(): Promise<void> {
    return Promise.reject(new Error('Orca has no snooze'));
  }

  snoozeTimes(): HostSnoozeTime[] {
    return [];
  }

  pin(): Promise<void> {
    return Promise.reject(new Error('Orca has no pinned chats Mozel can set'));
  }

  markUnread(threadId: string): Promise<void> {
    const mirror = this.mirrors.get(threadId);
    if (mirror) this.apply(threadId, mirror, { type: 'unseen' });
    return Promise.resolve();
  }

  autoSettle(): Promise<void> {
    return Promise.reject(new Error('Orca has no auto-settle'));
  }

  /**
   * A branch of the chat: Orca's own fork (Orca 1.4.284's `agentSession.create` with `forkFrom: { sessionId, throughItemId }`,
   * a `workspace` method on its list for a paired device; its fingerprint over the worktree, the agent and `forkFrom`, as
   * its `structuredAgentSessionCreateFingerprint` makes it), through the last answer of the turn before the one named (all
   * of it for none). Orca copies the agent's own conversation into a new chat in the same folder, the first staying as it
   * is; what it refuses (a run at work, an agent that branches only at its latest answer) is said in its words. The new
   * chat is named as T3 Code names a branch.
   */
  async fork(threadId: string, turnId: string | null, title?: string): Promise<string> {
    const { id, mirror, socket } = this.need(threadId);
    if (!mirror?.loaded) throw new Error('This conversation is not open');
    if (mirror.fork === 'unsupported') throw new Error('Orca cannot branch this chat’s agent');
    const turns = mirror.thread.turns;
    const upTo = turnId === null ? turns.length : turns.findIndex((turn) => turn.id === turnId);
    if (upTo < 0) throw new Error('That turn is not there any more');
    // The latest turn before it that answered (Orca's own `/compact` and `/clear` are turns of their own with no answer).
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
    const answer = rec(await socket.call('agentSession.create', { envelope: envelope('agentSession.create', sessionId, fields, null), ...fields }, 120_000));
    if (answer['ok'] === false) throw new Error(refusalWords(rec(answer['refusal'])));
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
    if (mirror) mirror[which] = text;
  }

  /**
   * A message that waits its turn, changed, taken out or sent now, by Orca's own verbs for its queue (Orca 1.4.284's
   * `agentSession.queuedMessageUpdate`, `queuedMessageDelete`, `queuedMessageSend`; `workspace` methods on its list for a
   * paired device, each in its envelope). A change names the body it changes by Orca's fingerprint of it (the send's
   * fingerprint over the body without who sent it, as Orca's `queuedMessageBodyFingerprint`): Orca refuses one that
   * changed meanwhile. Send now starts it at rest; while a run works Orca sends it as soon as it can.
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
      const status = str(rec(answer['value'])['status']);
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

  /** Orca's agents and models, read in its first worktree (a model list is per agent and folder in Orca). */
  private async readCatalog(socket: OrcaSocket, generation: number): Promise<void> {
    try {
      const listed = rec(await socket.call('bots.agentChoices', {}, 20_000))['agents'];
      const agents = (Array.isArray(listed) ? listed.filter((one): one is string => typeof one === 'string' && one !== '') : []).slice(0, 12);
      const first = [...this.worktrees.values()][0];
      const providers: HostProvider[] = [];
      for (const agent of agents) {
        const ask = { agent, ...(first ? { worktree: `id:${first.id}` } : {}) };
        let catalog = rec(await socket.call('agentSession.modelCatalog', ask, 35_000).catch(() => ({})));
        for (let wait = 0; catalog['listingInProgress'] === true && wait < 2; wait += 1) catalog = rec(await socket.call('agentSession.modelCatalog', { ...ask, waitForListing: true }, 35_000).catch(() => ({})));
        if (generation !== this.generation) return;
        const models = (Array.isArray(catalog['models']) ? catalog['models'].map(rec) : [])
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

  /** What Orca offers a new chat (shared/mozel-ai.ts; `AgentHost.modelCatalog`): its agents and their models, as read. */
  modelCatalog(): HostModelCatalog {
    const why = this.whyNot();
    if (why) return { hostId: this.id, name: this.name, why, providers: [] };
    const now = this.catalogNow?.generation === this.generation ? this.catalogNow : null;
    if (!now) return { hostId: this.id, name: this.name, why: 'Reading Orca’s agents: open the menu again in a moment', providers: [] };
    return { hostId: this.id, name: this.name, why: now.why, providers: now.providers };
  }

  // ----- a new chat --------------------------------------------------------------------------------

  /**
   * A new chat of Orca's in the project named or the project of the folder (a repository Orca knows), on the agent and
   * model chosen, in the access the user chose (asked for every tool unless they chose otherwise: Orca's own default is
   * full access, and Mozel never leaves a chat there unasked). Begun without words, its access set, then the words sent.
   */
  async launch(options: HostLaunchOptions): Promise<string> {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? 'Orca is not connected');
    let project = (options.projectId ? this.projects.get(options.projectId) : undefined) ?? (options.root !== undefined ? this.projectOfRoot(options.root) : undefined) ?? null;
    // A chat in no project (a quick chat): in Mozel's quick chats' project, made in Orca the first time.
    if (!project && options.projectId === undefined && options.root === undefined && this.deps.scratchDir) project = this.projects.get(await this.ensureScratch()) ?? null;
    if (!project) throw new Error(options.root !== undefined ? 'Orca does not know this folder: add the repository in Orca first' : 'Orca needs a project to begin a chat in');
    const worktree = options.workspace?.type === 'existing_worktree' ? options.workspace.worktreePath : project.root;
    // The agent as Orca names it: T3's instance ids (`claudeAgent`, `codex`), which every start in Mozel uses, are Orca's `claude` and `codex`.
    const agent = orcaAgentOf(options.instanceId ?? 'claude');
    const permissionMode = ORCA_PERMISSION_OF_ACCESS[options.access ?? 'supervised'];
    const sessionOptions: Record<string, string> = { permissionMode, ...(options.model ? { model: options.model } : {}) };
    const made = rec(await socket.call('agent.launch', { agent, target: { kind: 'existing', worktree: `path:${worktree}` }, sessionOptions, surface: 'chat', presentation: 'background' }, 120_000));
    const outcome = rec(made['outcome']);
    const sessionId = str(outcome['sessionId']);
    if (sessionId === '') throw new Error(`Orca began no chat${str(rec(made['receipt'])['detail']) ? `: ${str(rec(made['receipt'])['detail'])}` : ''}`);
    const threadId = orcaThreadId(sessionId);
    this.justLaunched.set(sessionId, Date.now());
    // The access and the mode, said again as the chat's own options (a launch option may be taken as a hint only).
    await this.mutate(socket, sessionId, undefined, 'agentSession.setOption', { key: 'permissionMode', value: permissionMode });
    if (options.plan) await this.mutate(socket, sessionId, undefined, 'agentSession.setOption', { key: 'interactionMode', value: 'plan' });
    if (options.title) await socket.call('agentSession.rename', { sessionId, name: options.title.trim().slice(0, 4096) }, 20_000).catch(() => undefined);
    // Orca keeps no context records (T3 Code's): the links to Mozel's own context that ride after a quick chat's words are
    // left out, and the words go as typed.
    const text = (options.context ? shownWords(options.text) : options.text).trim();
    // The pictures it begins with go into the new chat's store first, as any message's do.
    const pictures = await this.upload(socket, sessionId, options.images ?? []);
    if (text !== '' || pictures.length > 0) await this.mutate(socket, sessionId, undefined, 'agentSession.send', { body: messageBody(text, pictures) });
    await this.refreshLists(socket, this.generation);
    return threadId;
  }

  /**
   * A session an agent's program kept on this Mac (its own program's, never another's), taken in as Orca's own "resume" takes it (Orca 1.4.274's
   * `agentSession.create` with `resumeFrom: { providerSessionId }`: "identity only", Orca finds the transcript itself
   * under the agent's own home, for the worktree named): a chat of Orca's that goes on in the same conversation. The new
   * chat's id is the one Mozel chose for its envelope (Orca's create fingerprint: worktree, agent, resumeFrom). Mozel
   * sends no word of the session.
   */
  async importSession(session: HostSessionImport): Promise<HostSessionImported> {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? 'Orca is not connected');
    const project = session.roots.map((root) => this.projectOfRoot(root)).find((one) => one !== null) ?? null;
    if (!project) throw new Error('Orca does not know this folder: add the repository in Orca first');
    const sessionId = randomUUID();
    const fields = { worktree: `path:${session.cwd}`, agent: orcaAgentOf(session.program), resumeFrom: { providerSessionId: session.sessionId } };
    const answer = rec(await socket.call('agentSession.create', { envelope: envelope('agentSession.create', sessionId, fields, null), ...fields }, 120_000));
    if (answer['ok'] === false) throw new Error(refusalWords(rec(answer['refusal'])));
    this.justLaunched.set(sessionId, Date.now());
    await this.refreshLists(socket, this.generation);
    return { threadId: orcaThreadId(sessionId), brought: 1 };
  }

  /**
   * A repository on this machine added to Orca, as Orca's own Add repository does (its runtime's `repo.add`, Orca
   * 1.4's RPC: `path`, `kind`, `displayName`; read from its bundled server): Orca keeps it as a git repository. A folder
   * Orca lists already is left as it is. Its lists are read again at once, so that the project stands under Orca.
   */
  async addProject(root: string, title: string): Promise<void> {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? 'Orca is not connected');
    if (this.projectOfRoot(root)) return;
    // (Orca's refusal comes back as the call's error, in its words.)
    await socket.call('repo.add', { path: root, kind: 'git', displayName: title.trim().slice(0, 80) || path.basename(root) }, 30_000);
    await this.refreshLists(socket, this.generation);
    if (!this.projectOfRoot(root)) throw new Error('Orca did not list the repository it added');
  }

  /**
   * Mozel's quick chats' project in Orca, its id: Orca has no chat without a repository (`agent.launch` names a
   * worktree), so Mozel keeps a folder of its own in its profile, empty but for git's (one commit with nothing in it, made
   * with git's plumbing: no hook of the user's runs, no signing is asked), and adds it to Orca once with Orca's `repo.add`
   * as "Mozel Quick Chats". Written into Orca: that one project; each quick chat is then one of Orca's chats in it.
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
    const added = rec(await socket.call('repo.add', { path: root, kind: 'git', displayName: ORCA_QUICK_CHATS }, 60_000));
    const project = projectOf(added['repo']);
    if (!project) throw new Error('Orca added no project for Mozel’s quick chats');
    await this.refreshLists(socket, this.generation);
    if (!this.projects.has(project.id)) this.projects.set(project.id, project);
    return project.id;
  }

  createFromThread(): Promise<string> {
    return Promise.reject(new Error('Orca has no chats without a repository'));
  }

  search(): Promise<Array<{ threadId: string; projectId: string; snippet: string; source: string; line: HostLine | null }>> {
    return Promise.resolve([]);
  }

  shutdown(): void {
    this.enabled = false;
    this.disconnect();
  }

  working(): boolean {
    return [...this.lines.values()].some((line) => line.activity !== null && !ENDED.has(line.activity));
  }

  /**
   * Orca's rate limits: `accounts.list` with `refreshUsage: false` (its schema's default is true, which would make
   * Orca ask its providers now): what Orca keeps from its own polls, every 15 minutes. Only `rateLimits` is taken; the
   * accounts beside it (names, addresses) are not.
   */
  private async readRateLimits(socket: OrcaSocket, generation: number): Promise<void> {
    try {
      const answer = rec(await socket.call('accounts.list', { refreshUsage: false }, 20_000));
      if (generation !== this.generation) return;
      this.rateLimits = answer['rateLimits'] ?? null;
      this.deps.usageChanged?.('plan');
    } catch (error) {
      if (generation === this.generation) console.warn('[orca] rate limits could not be read:', error instanceof Error ? error.message : error);
    }
  }

  /** The plans' usage as Orca last said it; none while the socket is closed. */
  planUsage(now = Date.now()): AgentUsage[] {
    if (!this.socket?.open || this.rateLimits === null) return [];
    return planOfOrca(this.rateLimits, now);
  }

  /**
   * The tokens Orca's usage analytics counted (`usage.call`, its Stats pane's read): for each provider not counted
   * by an earlier source (`covered`), whether its analytics are on (`getScanState`, never turned on by Mozel), then the
   * daily totals of 30 days and the models of the week and of 30 days, over every session on this Mac (`scope: 'all'`).
   * Orca rescans at most every five minutes on its own rule. Asked at most once a minute.
   */
  async tokenUsage(_days: number, now = Date.now(), covered: ReadonlySet<string> = new Set()): Promise<HostTokens> {
    const socket = this.socket;
    if (!socket?.open || this.stateNow.kind !== 'connected') return { records: [], covers: [] };
    const key = [...covered].sort().join(',');
    if (this.analytics && this.analytics.covered === key && now - this.analytics.at < 60_000) return this.analytics.read;
    const generation = this.generation;
    const read = (async (): Promise<HostTokens> => {
      const out: HostTokens = { records: [], covers: [], models: [], what: 'usage analytics' };
      const covers: string[] = [];
      for (const { prefix, provider } of ORCA_USAGE) {
        if (covered.has(provider) || generation !== this.generation) continue;
        const scan = rec(await socket.call('usage.call', { method: `${prefix}:getScanState` }, 20_000));
        if (scan['enabled'] !== true) continue;
        const ask = (verb: string, params: Record<string, unknown>) => socket.call('usage.call', { method: `${prefix}:${verb}`, params: { scope: 'all', ...params } }, 120_000);
        out.records.push(...usageRecordsOfOrca(provider, await ask('getDaily', { range: '30d' })));
        out.models!.push(...modelSpansOfOrca(provider, 7, await ask('getBreakdown', { range: '7d', kind: 'model' })), ...modelSpansOfOrca(provider, 30, await ask('getBreakdown', { range: '30d', kind: 'model' })));
        covers.push(provider);
      }
      return { ...out, covers };
    })();
    this.analytics = { at: now, covered: key, read };
    read.catch(() => {
      if (this.analytics?.read === read) this.analytics = null;
    });
    return read;
  }

  /**
   * One call of Orca's RPC over the link's socket, for Orca's bots (main/orca/bots.ts): the same paired device and grant
   * as every other call of the link. Thrown in words while Orca is not connected.
   */
  async call(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    const socket = this.socket;
    if (!socket?.open || this.stateNow.kind !== 'connected') throw new Error(this.whyNot() ?? 'Orca is not connected');
    return socket.call(method, params, timeoutMs);
  }

  /**
   * A chat that stands somewhere else than in a project's folder: a bot's (its Home Chat and its other chats, and a group
   * member's turn, run in a bot's or a group's home: Orca's folder workspaces). Its row in Mozel stands under its bot.
   */
  holdsElsewhere(threadId: string): boolean {
    const id = orcaSessionIdOf(threadId);
    if (!id) return false;
    return this.botSessions.has(id) || str(this.agentRows.get(id)?.['worktreeId']).startsWith('folder:') || id.startsWith('bot-group-member-');
  }

  /** The sessions of the bots' chats, as main/orca/bots.ts last read them. */
  /**
   * The bots as main/orca/bots.ts read them last: each followed chat's cards (a new bot a bot proposes, …) are told again
   * as they stand now (made, answered on another device, a name taken meanwhile).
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

  setBotSessions(ids: ReadonlySet<string>): void {
    this.botSessions = new Set([...ids, ...[...this.justLaunched.keys()].filter((id) => this.botSessions.has(id))]);
  }

  /**
   * A chat of a bot's that Mozel is about to show (just opened or begun by Orca for it): held under its bot, and stood for
   * by the status feed until Orca's list names it; the lists are read again now.
   */
  async botChatOpened(sessionId: string): Promise<void> {
    // One Mozel holds and Orca's list names already (a bot's Home Chat pressed again): shown at once, nothing read.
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

  /** What Orca said it can do (`status.get`'s capabilities), for a test. */
  orcaCapabilities(): string[] {
    return [...this.capabilitiesSaid];
  }
}

/** Orca's chunk of an upload (`AGENT_SESSION_ATTACHMENT_CHUNK_BYTES`): 384 KiB of bytes, 512 KiB of base64 on the wire. */
export const ORCA_UPLOAD_CHUNK = 384 * 1024;
/** What Send Now does in a chat of Orca's while a run works (Orca's steer, as in Orca 1.4.284). */
const ORCA_STEER = 'Stop this turn and send it now: the agent answers it next';
/** Said when a picture goes to a chat whose agent Orca says takes none (`acceptsImages: false`). */
const NO_PICTURES = 'This chat’s agent takes no pictures in Orca: only words go to it';
const PICTURE_ENDING: Readonly<Record<string, string>> ={ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** An upload's appends as Orca takes them (`agentSessionAttachmentAppends`): whole chunks from offset 0; an empty file one empty append. */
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
 * A message of the user's as Orca's own composer makes it (`kind: 'message'`, `role: 'user'`): its words when there are
 * any, then a picture block (`image-ref`) for each stored picture's path, and the skills its words name (`skills`).
 */
export function messageBody(text: string, pictures: readonly string[], skills: ReadonlyArray<{ name: string; path: string }> = []): { kind: 'message'; role: 'user'; blocks: Array<{ type: 'text'; text: string } | { type: 'image-ref'; path: string }>; skills?: Array<{ name: string; path: string }> } {
  return { kind: 'message', role: 'user', blocks: [...(text !== '' ? [{ type: 'text' as const, text }] : []), ...pictures.map((one) => ({ type: 'image-ref' as const, path: one }))], ...(skills.length > 0 ? { skills: [...skills] } : {}) };
}

/** The most of a paste file read for the conversation: a longer one shows its head, and says how long it was. */
export const ORCA_PASTE_MAX = 512 * 1024;

/**
 * The words of a long paste Orca keeps as a file of a chat's attachment store (a path `isOrcaAttachmentPath` holds, a
 * plain file, not a link), its head when it is longer than ORCA_PASTE_MAX; null where it cannot be read. Read at once (the
 * chat's events are made in one pass), once per path (the thread keeps it).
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

/** A picture file a chat's journal named: a plain file whose first bytes are the picture its name says, PICTURE_MAX at most. */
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

/** Orca's id of an agent for the name Mozel's starts use (T3's instance ids): `claudeAgent` is Orca's `claude`. */
export function orcaAgentOf(instanceId: string): string {
  if (instanceId === 'claudeAgent' || instanceId.startsWith('claude')) return 'claude';
  if (instanceId.startsWith('codex')) return 'codex';
  return instanceId;
}

/** The agent's name as Mozel writes it from Orca's id. */
function agentName(agent: string): string {
  if (agent === 'claude') return 'Claude Code';
  if (agent === 'codex') return 'Codex';
  return agent === '' ? 'Agent' : agent.slice(0, 1).toUpperCase() + agent.slice(1);
}

/** What Orca's `agentSession.options` offers: the models with their efforts, the conversation commands. */
export function catalogOf(options: Rec, agent: Rec = {}): AgentCatalog {
  const models: AgentModel[] = (Array.isArray(options['models']) ? options['models'].map(rec) : []).map((model) => ({
    id: str(model['id']),
    name: str(model['label'], str(model['id'])),
    says: str(model['description']),
    efforts: (Array.isArray(model['efforts']) ? model['efforts'].map(rec) : []).map((effort) => str(effort['value'])).filter((one) => one !== ''),
  })).filter((model) => model.id !== '');
  const commands = (Array.isArray(options['conversationCommands']) ? options['conversationCommands'] : []).filter((one): one is string => typeof one === 'string').map((name) => ({ name, says: name === 'clear' ? 'Begins a fresh context' : name === 'compact' ? 'Makes the context shorter' : '', hint: '' }));
  // The agent's own (`agentSession.commands`' `commands`: `{ name, description?, argumentHint?, kind?, path? }`), split as
  // Orca's composer splits them: a `skill` (with the path its message names) after `$`, the rest after `/`.
  const listed = (Array.isArray(agent['commands']) ? agent['commands'] : []).map(rec).filter((one) => /^[A-Za-z0-9][\w:.-]*$/.test(str(one['name'])));
  const own = listed.filter((one) => one['kind'] !== 'skill' && !commands.some((had) => had.name === one['name'])).map((one) => ({ name: str(one['name']), says: str(one['description']), hint: str(one['argumentHint']) }));
  const skills = listed.filter((one) => one['kind'] === 'skill' && str(one['path']) !== '').map((one) => ({ name: str(one['name']), says: str(one['description']), scope: '' }));
  return { models, commands: [...commands, ...own], skills, modes: [], version: null };
}

/** The skills Orca listed for a chat (`agentSession.commands`), each one's file by its name: what a message's `skills` names. */
export function skillPathsOf(agent: Rec): Map<string, string> {
  return new Map((Array.isArray(agent['commands']) ? agent['commands'] : []).map(rec).filter((one) => one['kind'] === 'skill' && str(one['name']) !== '' && str(one['path']) !== '').map((one) => [str(one['name']), str(one['path'])]));
}

/**
 * The skills a message names (`$name`, as Orca's composer finds them: a `$` at the start or after a space), with their files,
 * 16 at most (Orca's limit): what goes in the message's `skills`, so that Orca hands the agent each skill.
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
