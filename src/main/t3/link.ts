// The link to T3 Code (docs/decisions/0014-t3-code.md): Mozel as one more client of the user's own T3 server, on this
// machine only. It finds the server (its record in T3's home), opens one socket with Mozel's credential (main/t3/auth.ts),
// keeps T3's list of projects and threads, follows the threads that are open in Mozel (their history, then each change),
// and carries out what the user presses in Mozel's conversation: a message, a stop, an answer, a mode, a model. Every
// write is a command of T3's own protocol, sent only on the user's press; T3 holds the conversation, so what is said in
// either app is in both. Nothing of T3's settings is changed.
//
// It knows nothing of windows: what it tells goes out through the functions it is given, like the engine's.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants as fsConstants } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { newThread, reduceThread, summaryOf, type AgentAccess, type AgentAnswer, type AgentCapabilities, type AgentCatalog, type AgentEvent, type AgentModel, type AgentProviderChoices, type AgentSkill, type AgentThread, type AgentUsage, type ThreadSummary } from '../../shared/agent.ts';
import { coversOfT3, planOfT3, usageAsk, usageRecordsOfT3, type HostTokens } from '../../shared/host-usage.ts';
import type { Task } from '../../shared/tasks.ts';
import { driverOfInstance, isScratchProject, lineOf, projectOf, summaryOfLine, t3SnoozeTimes, taskOfLine, type T3Line, type T3Project, type T3SnoozeTime } from '../../shared/t3-shell.ts';
import { effortOf, EFFORT_OPTIONS, MODE_OF_ACCESS, T3_ATTACHMENT_ID, T3Thread } from '../../shared/t3-thread.ts';
import { mozelThreadId, PAIRING_CODE, readPairingPaste, readRuntime, scopesLacking, scopesOf, T3_PRESET, T3_PROTOCOL, T3_SCOPE_LIST, t3ThreadIdOf, type T3Runtime } from '../../shared/t3-wire.ts';
import { dpopProof, pair, renew, socketAddress, T3AuthError, type CredentialStore, type Fetch, type T3Credential } from './auth.ts';
import { T3CallError, T3Socket, type SocketMaker } from './client.ts';
import { cardFailureWords, secretAnswer } from '../../shared/t3-cards.ts';
import { heldStatus, limitsOfT3, type HostLimits, type AgentHost, type AgentHostCapabilities, type AgentHostState, type AgentHostStateKind, type HostLaunchOptions, type HostModelCatalog, type HostSessionImport, type HostSessionImported, type HostScope, type PairingWords } from '../../shared/agent-hosts.ts';
import { pickModel } from '../../shared/mozel-ai.ts';
import { isQuickChat, quickChatAllows, QUICK_CHAT_TAG } from '../../shared/quick-chat.ts';
import { importedThreadOf, importRootOf, notTakenWords } from '../session-import.ts';

export type T3StateKind = AgentHostStateKind;

/** What Settings › Agents shows of the link: every host's shape (shared/agent-hosts.ts). */
export type T3StateView = AgentHostState;

export interface T3LinkDeps {
  /** T3's home folder (`~/.t3`; a test's own). */
  home: () => string;
  credentials: CredentialStore;
  fetch: Fetch;
  socket: SocketMaker;
  /** How Mozel names itself to T3 (its Authorized clients list shows it). */
  label: string;
  version: string;
  /** The link's state changed. */
  stateChanged: (state: T3StateView) => void;
  /** T3's projects or threads changed (rows, marks, names). */
  listChanged: () => void;
  /** One event of one thread Mozel shows, numbered as the engine's are (`agent:event`). */
  event: (threadId: string, seq: number, event: AgentEvent) => void;
  /** T3 said its providers again (their status, models, usage limits): the dashboard's plan reads them anew. */
  providersChanged?: () => void;
  /** Something the user should hear of while looking elsewhere (a request, a finished or failed run). */
  attention?: (threadId: string, title: string, why: 'request' | 'done' | 'failed') => void;
  /** T3's scheduled tasks changed (its own stream). */
  scheduledChanged?: () => void;
  /** The side store follows T3's shell (main/t3/side.ts): a line changed, a thread deleted, a project removed, a fresh snapshot. */
  heard?: (line: T3Line, before: T3Line | null) => void;
  removed?: (threadId: string, title: string) => void;
  projectRemoved?: (projectId: string) => void;
  snapshot?: (lines: T3Line[]) => void;
  /** How long to wait between tries while T3 is not there (tests give less). */
  retryMs?: number;
  /** The names and addresses this Mac answers to (a pairing link may name one when T3 shares itself on the network). */
  thisMac?: () => ReadonlySet<string>;
}

/**
 * The names and addresses this Mac answers to: loopback, every address of its own network interfaces, and its host
 * name. A pairing link of T3's that names one of them is a link to the T3 on this Mac (T3 puts its network address in
 * the link when it shares itself on the network); its code is used with the loopback address of T3's own record only.
 */
export function thisMacNames(): Set<string> {
  const names = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const one of list ?? []) names.add(one.address.replace(/%.*$/, '').toLowerCase());
  }
  const host = os.hostname().toLowerCase();
  if (host) {
    names.add(host);
    names.add(host.endsWith('.local') ? host : `${host}.local`);
  }
  return names;
}

/** What T3's `t3 auth pairing create --json` prints, read: its one-time code, or null. */
export function codeFromPairingCreate(stdout: string): string | null {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = (JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>)['credential'];
    return typeof value === 'string' && PAIRING_CODE.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** What a new thread of T3's is begun with (decision 0015: `launch` is the one call every start goes through): every host's shape. */
export type T3LaunchOptions = HostLaunchOptions;

interface Mirror {
  t3: T3Thread;
  thread: AgentThread;
  seq: number;
  stop: (() => void) | null;
  /** The snapshot came: until then the page is shown what the shell knows. */
  loaded: boolean;
  /** Older history is being read (a bounded window). */
  paging: boolean;
  draft: string;
  stash: string;
  /**
   * Another provider's model picked in Mozel, held for the next message: T3's own composer keeps such a pick in its draft
   * and sends it with the message (`message.dispatch`'s `modelSelection`), never alone ("Another instance replaces the
   * live session, which may hold an open question; that pick still waits for a sent message": useApplyThreadModelPick).
   */
  next: { instanceId: string; model: string; options: Array<{ id: string; value: unknown }> } | null;
  viewedAt: number;
  /** What was said in the thread this one was branched off, up to the fork's run (T3's own client shows it so): read once. */
  inherited: { turns: AgentThread['turns']; entries: AgentThread['entries'] } | null;
  inheriting: boolean;
  /** What T3 waits on after the run ended, as Mozel last showed it (`heldStatus`); null: nothing. */
  held?: string | null;
}

const ENDED = new Set(['completed', 'interrupted', 'failed', 'cancelled']);
/** How many threads are followed at once (the ones last opened; one at work or asking is kept). */
const FOLLOWED_MAX = 16;
/** How much older history is read into a long thread at most (T3 sends ten user turns a page). */
const HISTORY_PAGES_MAX = 20;
/** The longest prompt T3's server takes (its `PROVIDER_SEND_TURN_MAX_PROMPT_CHARS`), said in Mozel's field before it is refused. */
const PROMPT_MAX = 120_000;

export class T3Link implements AgentHost {
  readonly id = 't3' as const;
  readonly name = 'T3 Code';
  private readonly deps: T3LinkDeps;
  private enabled = false;
  private socket: T3Socket | null = null;
  private runtime: T3Runtime | null = null;
  private credential: T3Credential | null = null;
  private stateNow: T3StateView = { kind: 'off', origin: null, version: null, label: null, projects: 0, threads: 0, said: '', scopes: [] };
  private retryTimer: NodeJS.Timeout | null = null;
  private retryDelay = 0;
  private connecting: Promise<void> | null = null;
  private readonly projects = new Map<string, T3Project>();
  private readonly lines = new Map<string, T3Line>();
  private shellSequence = 0;
  private shellStop: (() => void) | null = null;
  private readonly mirrors = new Map<string, Mirror>();
  private providers: unknown[] = [];
  private settings: Record<string, unknown> = {};
  /** T3's scheduled tasks (its Scheduled tasks page), from its own stream; the server's zone for fixed times. */
  private scheduled: { tasks: unknown[]; timeZone: string | null } = { tasks: [], timeZone: null };
  private scheduledStop: (() => void) | null = null;
  /** T3's "No project" (`projects.ensureScratch`), once asked for on this connection. */
  private scratchId: string | null = null;
  private environmentId: string | null = null;
  /** What T3's server says it can do (its descriptor's `capabilities`), not the host's verbs (`capabilities()`). */
  private serverCapabilities: Record<string, unknown> = {};
  /** The order of the shell's stream: a resubscription goes on from the last sequence (or takes a new snapshot). */
  private generation = 0;
  /** The quick chats begun from here in this run (their tag is T3's, said a moment later by the shell). */
  private readonly quickBegun = new Set<string>();
  /** The requests Mozel answered itself (a quick chat's web search or fetch), by thread and request: each once. */
  private readonly allowedHere = new Set<string>();

  constructor(deps: T3LinkDeps) {
    this.deps = deps;
  }

  // ----- the host (shared/agent-hosts.ts) ----------------------------------------------------------

  /** What T3 Code 0.1.11 offers of the hosts' verbs: all of them. */
  capabilities(): AgentHostCapabilities {
    return {
      pairing: 'link',
      scopes: true,
      queue: true,
      steer: true,
      projects: true,
      scratch: true,
      worktree: true,
      settle: true,
      snooze: true,
      pin: true,
      archive: true,
      delete: true,
      fork: true,
      markUnread: true,
      rename: true,
      autoSettle: true,
      plan: true,
      model: true,
      effort: true,
      access: true,
      search: true,
      openApp: true,
    };
  }

  scopesAsked(): HostScope[] {
    return [...T3_SCOPE_LIST];
  }

  pairingWords(): PairingWords {
    return {
      hint: 'The code or the link works, whichever you copied. Mozel uses it once and keeps a key of its own, sealed in the Keychain; it talks to T3 Code on this Mac only.',
      placeholder: 'Paste the code or the link',
      // T3 Code 0.1.11's own words (`ConnectionsSettings.tsx`, `AuthorizedClientsSettings.tsx`).
      steps: ['In T3 Code, open Settings › Sharing & access.', 'Under Authorized clients, press Create link, then Create link again in the box that opens.', 'Press Copy code (behind Share, it is Copy code only), then paste it here.'],
      quick: this.pairingCommand() ? 'Mozel asks T3 Code’s own t3 command for a one-time code and uses it at once: nothing to copy. T3 Code must be running.' : null,
    };
  }

  /**
   * T3's own command line, as T3 Code writes it into its home (`<home>/bin/t3`, the script that runs the desktop app's
   * bundled CLI); null where it is not there or cannot be run. Never a program found on the PATH.
   */
  private pairingCommand(): string | null {
    if (process.platform === 'win32') return null;
    const file = path.join(this.deps.home(), 'bin', 't3');
    try {
      accessSync(file, fsConstants.X_OK);
      return file;
    } catch {
      return null;
    }
  }

  /** T3 Code's desktop app on this Mac (its bundle id), for the agents' own settings; false where it is not installed. */
  async openApp(): Promise<boolean> {
    if (process.platform !== 'darwin') return false;
    const { execFile } = await import('node:child_process');
    return new Promise<boolean>((resolve) => execFile('open', ['-b', 'com.t3tools.t3code'], (error) => resolve(!error)));
  }

  // ----- the state -------------------------------------------------------------------------------

  state(): T3StateView {
    return this.stateNow;
  }

  private setState(kind: T3StateKind, said = ''): void {
    const next: T3StateView = { kind, origin: this.runtime?.origin ?? null, version: this.stateNow.version, label: this.stateNow.label, projects: this.projects.size, threads: [...this.lines.values()].filter((line) => !line.archived && !line.deleted).length, said, scopes: scopesOf(this.credential?.scope ?? '') };
    if (JSON.stringify(next) === JSON.stringify(this.stateNow)) return;
    this.stateNow = next;
    this.deps.stateChanged(next);
  }

  /** Turns the link on or off (Settings › Agents). Off, nothing is asked of T3 and no thread of it is shown. */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) {
      this.disconnect();
      this.projects.clear();
      this.lines.clear();
      // The lists were dropped: the next subscription is a fresh one (a resumed one brings events only, and the rows
      // would stay away until Mozel restarted).
      this.shellSequence = 0;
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

  /** Tries again now (the Mac woke, the user pressed Try Again, T3 was opened). */
  wake(): void {
    if (!this.enabled) return;
    if (this.socket?.open) {
      // A socket that slept may be dead without knowing: asked once; one that answers stays.
      void this.socket.call('server.getConfig', {}, 5_000).catch(() => this.socket?.close());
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
    this.shellStop?.();
    this.shellStop = null;
    this.scheduledStop?.();
    this.scheduledStop = null;
    this.scratchId = null;
    const socket = this.socket;
    this.socket = null;
    this.generation += 1;
    socket?.close();
    for (const mirror of this.mirrors.values()) mirror.stop = null;
  }

  private async readRuntime(): Promise<T3Runtime | null> {
    const raw = await readFile(path.join(this.deps.home(), 'userdata', 'server-runtime.json'), 'utf8').catch(() => null);
    if (raw === null) return null;
    try {
      return readRuntime(JSON.parse(raw));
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
    const runtime = await this.readRuntime();
    if (!runtime) {
      this.runtime = null;
      this.setState('not-running', 'T3 Code is not running');
      return this.retry();
    }
    this.runtime = runtime;
    // The server says who it is and which protocol it speaks before anything is asked with a token.
    let descriptor: Record<string, unknown>;
    try {
      const answer = await this.deps.fetch(`${runtime.origin}/.well-known/t3/environment`, { method: 'GET', headers: { accept: 'application/json' } });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      descriptor = (await answer.json()) as Record<string, unknown>;
    } catch {
      this.setState('not-running', 'T3 Code is not running');
      return this.retry();
    }
    const protocol = Number(descriptor['orchestrationProtocolVersion']);
    this.stateNow = { ...this.stateNow, version: typeof descriptor['serverVersion'] === 'string' ? descriptor['serverVersion'] : null, label: typeof descriptor['label'] === 'string' ? descriptor['label'] : null };
    if (protocol !== T3_PROTOCOL) {
      this.setState('protocol', `This T3 Code speaks protocol ${Number.isFinite(protocol) ? protocol : 'unknown'}; Mozel speaks ${T3_PROTOCOL}. Use T3 Code itself until Mozel is updated`);
      return;
    }
    this.environmentId = typeof descriptor['environmentId'] === 'string' ? descriptor['environmentId'] : null;
    this.serverCapabilities = descriptor['capabilities'] && typeof descriptor['capabilities'] === 'object' ? (descriptor['capabilities'] as Record<string, unknown>) : {};
    let credential = this.credential ?? (await this.deps.credentials.read());
    if (credential?.environmentId && this.environmentId && credential.environmentId !== this.environmentId) credential = null;
    if (!credential) {
      this.setState('needs-pairing');
      return;
    }
    // The server may listen on another port since the pairing: the credential goes with the server, not the port.
    credential = { ...credential, origin: runtime.origin };
    this.setState('connecting');
    try {
      if (credential.kind === 'dpop' && credential.expiresAt < Date.now() + 60_000) {
        credential = await renew(this.deps.fetch, credential);
        await this.keep(credential);
      }
      this.credential = credential;
      const address = await socketAddress(this.deps.fetch, credential, runtime.origin.replace(/^http/, 'ws'), T3_PROTOCOL, { surface: 'mozel', version: this.deps.version }).catch(async (error: unknown) => {
        // A token that expired renews once and tries again; one that is refused needs a new pairing.
        if (error instanceof T3AuthError && error.status === 401 && credential?.kind === 'dpop') {
          credential = await renew(this.deps.fetch, credential);
          await this.keep(credential);
          this.credential = credential;
          return socketAddress(this.deps.fetch, credential, runtime.origin.replace(/^http/, 'ws'), T3_PROTOCOL, { surface: 'mozel', version: this.deps.version });
        }
        throw error;
      });
      const generation = (this.generation += 1);
      const socket = new T3Socket(address, this.deps.socket, (why) => this.lost(generation, why));
      this.socket = socket;
      await socket.opened().catch(async (error: unknown) => {
        // The upgrade was refused: 426 is the protocol's gate (an HTTP probe says which it was).
        const probe = await this.deps.fetch(`${runtime.origin}/ws?orchestrationProtocol=${T3_PROTOCOL}`, { method: 'GET', headers: {} }).catch(() => null);
        if (probe?.status === 426) throw new ProtocolRefused();
        throw error;
      });
      this.retryDelay = 0;
      await this.follow(socket, generation);
      this.setState('connected');
    } catch (error) {
      this.socket?.close();
      this.socket = null;
      if (error instanceof ProtocolRefused) return this.setState('protocol', `T3 Code refused Mozel’s protocol (${T3_PROTOCOL}): its version is newer than Mozel knows. Use T3 Code itself until Mozel is updated`);
      if (error instanceof T3AuthError && (error.status === 401 || error.status === 403)) {
        this.credential = null;
        await this.deps.credentials.write(null).catch(() => undefined);
        return this.setState('needs-pairing', 'T3 Code no longer knows Mozel: pair again below');
      }
      this.setState('error', error instanceof Error ? error.message : String(error));
      this.retry();
    }
  }

  private async keep(credential: T3Credential): Promise<void> {
    await this.deps.credentials.write({ ...credential, ...(this.environmentId ? { environmentId: this.environmentId } : {}) });
  }

  private lost(generation: number, why: string): void {
    if (generation !== this.generation) return;
    this.socket = null;
    this.shellStop = null;
    for (const mirror of this.mirrors.values()) mirror.stop = null;
    if (!this.enabled) return;
    console.warn('[t3] the connection was lost:', why);
    this.setState('connecting', 'The connection to T3 Code was lost: trying again');
    this.retry();
  }

  /**
   * Pairs with what the user pasted: the code alone or any link T3 lets them copy (`readPairingPaste`). Its one-time
   * code becomes Mozel's own credential, exchanged with the T3 server on this Mac at the address of T3's own record.
   */
  async pairWith(text: string): Promise<void> {
    const paste = readPairingPaste(text, this.deps.thisMac?.() ?? thisMacNames());
    if (!paste.ok) throw new Error(paste.why);
    const record = await this.readRuntime();
    const runtime = record ?? (paste.origin ? { origin: paste.origin, port: Number(new URL(paste.origin).port) || 80, pid: null } : null);
    if (!runtime) throw new Error('T3 Code is not running on this Mac: open it, then press Pair again');
    await this.reachable(runtime);
    await this.pairToken(runtime, paste.token);
  }

  /**
   * Pairs on one press: T3's own command line issues a one-time code for exactly the scopes Mozel
   * asks (`t3 auth pairing create --json`, five minutes), and Mozel exchanges it at once, as if it had been pasted. The
   * code is never shown, logged or kept; T3's own files are read only by T3's own program.
   */
  async pairQuickly(): Promise<void> {
    const command = this.pairingCommand();
    if (!command) throw new Error('T3 Code’s t3 command is not on this Mac: open T3 Code once, or paste a code from it below');
    const runtime = await this.readRuntime();
    if (!runtime) throw new Error('T3 Code is not running on this Mac: open it, then press Pair with T3 Code again');
    await this.reachable(runtime);
    const home = this.deps.home();
    const args = ['auth', 'pairing', 'create', '--json', '--ttl', '5m', '--label', this.deps.label, '--base-dir', home, ...T3_SCOPE_LIST.flatMap((one) => ['--scope', one.scope])];
    const code = await new Promise<string>((resolve, reject) => {
      execFile(command, args, { timeout: 45_000, maxBuffer: 256 * 1024, env: { ...process.env, T3CODE_HOME: home } }, (error, stdout, stderr) => {
        const made = error ? null : codeFromPairingCreate(String(stdout));
        if (made) return resolve(made);
        // T3's own words for why, never its output (which would hold the code).
        const why = String(stderr).trim().split('\n').filter((line) => line.trim() !== '').pop()?.slice(0, 200) ?? '';
        const timedOut = Boolean(error && (error as { killed?: boolean }).killed);
        reject(new Error(timedOut ? 'T3 Code’s t3 command did not answer in 45 seconds: paste a code from T3 Code below instead' : `T3 Code’s t3 command made no code${why ? ` (${why})` : ''}: paste one from T3 Code below instead`));
      });
    });
    await this.pairToken(runtime, code);
  }

  /** T3's server answers at the address of its record (its descriptor), or pairing stops in words. */
  private async reachable(runtime: T3Runtime): Promise<void> {
    this.runtime = runtime;
    const answer = await this.deps.fetch(`${runtime.origin}/.well-known/t3/environment`, { method: 'GET', headers: { accept: 'application/json' } }).catch(() => null);
    if (!answer?.ok) throw new Error('T3 Code is not running on this Mac: open it, then press Pair again');
    const descriptor = (await answer.json()) as Record<string, unknown>;
    this.environmentId = typeof descriptor['environmentId'] === 'string' ? descriptor['environmentId'] : null;
  }

  /** The one-time code exchanged for Mozel's own credential, kept, and the link connected with it. */
  private async pairToken(runtime: T3Runtime, token: string): Promise<void> {
    const credential = await pair(this.deps.fetch, runtime.origin, token, this.deps.label);
    this.credential = credential;
    await this.keep(credential);
    this.disconnect();
    this.enabled = true;
    this.retryDelay = 0;
    await this.connect();
  }

  /** Forgets Mozel's credential (T3's own list still names Mozel until it is revoked there: Settings › Sharing & access). */
  async forget(): Promise<void> {
    this.disconnect();
    this.credential = null;
    await this.deps.credentials.write(null);
    this.projects.clear();
    this.lines.clear();
    this.shellSequence = 0;
    this.mirrors.clear();
    this.setState(this.enabled ? 'needs-pairing' : 'off');
    this.deps.listChanged();
  }

  // ----- the list ---------------------------------------------------------------------------------

  private async follow(socket: T3Socket, generation: number): Promise<void> {
    // The providers and their models (what a new thread may run on), and T3's defaults.
    let configured: () => void = () => undefined;
    const config = new Promise<void>((resolve) => {
      configured = resolve;
    });
    socket.stream('subscribeServerConfig', {}, (values) => {
      let providers = false;
      for (const value of values) {
        const item = value as Record<string, unknown>;
        // A snapshot carries `config`; every later event its `payload` (contracts' ServerConfigStreamEvent: `providerStatuses`
        // with the whole list, `settingsUpdated`). Both are read, so a provider's usage limits, status and models stay
        // current after the connect.
        const cfg = (item['config'] ?? item['payload'] ?? item) as Record<string, unknown>;
        if (Array.isArray(cfg['providers'])) {
          this.providers = cfg['providers'] as unknown[];
          providers = true;
        }
        if (cfg['settings'] && typeof cfg['settings'] === 'object') this.settings = cfg['settings'] as Record<string, unknown>;
        if (Array.isArray(item['providers'])) {
          this.providers = item['providers'] as unknown[];
          providers = true;
        }
      }
      if (providers && generation === this.generation) this.deps.providersChanged?.();
      configured();
    });
    let synced: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      synced = resolve;
    });
    // Only the first snapshot of a fresh subscription holds the lists. T3 also sends a snapshot of the projects' metadata
    // alone (empty thread lists, `loadProjectMetadataSnapshot`): after the first one, and as the first item of a resumed
    // subscription before the events it replays (T3 0.1.11 may send two snapshots in one chunk). Taken as lists, it would
    // empty Mozel's rows.
    const resumed = this.shellSequence > 0;
    let authoritative = false;
    const shell = socket.stream('orchestration.subscribeShell', { afterSequence: this.shellSequence, requestCompletionMarker: true }, (values) => {
      if (generation !== this.generation) return;
      let changed = false;
      for (const value of values) {
        const item = value as Record<string, unknown>;
        const kind = item['kind'];
        const sequence = typeof item['sequence'] === 'number' ? item['sequence'] : null;
        if (sequence !== null) this.shellSequence = Math.max(this.shellSequence, sequence);
        if (kind === 'snapshot') {
          const snap = (item['snapshot'] ?? {}) as Record<string, unknown>;
          const threads = Array.isArray(snap['threads']) ? (snap['threads'] as unknown[]) : [];
          const archived = Array.isArray(snap['archivedThreads']) ? (snap['archivedThreads'] as unknown[]) : [];
          const metadataOnly = authoritative || (resumed && threads.length === 0 && archived.length === 0);
          if (metadataOnly) {
            for (const raw of (snap['projects'] as unknown[]) ?? []) {
              const project = projectOf(raw);
              if (project) this.projects.set(project.id, project);
            }
            changed = true;
            continue;
          }
          authoritative = true;
          this.projects.clear();
          this.lines.clear();
          for (const raw of (snap['projects'] as unknown[]) ?? []) {
            const project = projectOf(raw);
            if (project) this.projects.set(project.id, project);
          }
          for (const raw of (snap['threads'] as unknown[]) ?? []) this.keepLine(lineOf(raw, 'active'));
          for (const raw of (snap['archivedThreads'] as unknown[]) ?? []) this.keepLine(lineOf(raw, 'archive'));
          if (typeof snap['snapshotSequence'] === 'number') this.shellSequence = snap['snapshotSequence'];
          this.deps.snapshot?.([...this.lines.values()]);
          changed = true;
        } else if (kind === 'project.updated') {
          const project = projectOf(item['project']);
          if (project) this.projects.set(project.id, project);
          changed = true;
        } else if (kind === 'project.removed') {
          this.projects.delete(String(item['projectId']));
          this.deps.projectRemoved?.(String(item['projectId']));
          changed = true;
        } else if (kind === 'thread.updated') {
          this.keepLine(lineOf(item['thread'], item['location'] === 'archive' ? 'archive' : 'active'));
          changed = true;
        } else if (kind === 'thread.removed') {
          // Gone from one of T3's two lists. From the active list: archived or deleted, and T3 streams nothing more of
          // it (its archive list is in the snapshot alone: its server's `shellStreamItemFromThreadShell`): the line is kept
          // as archived, and T3 is asked once whether the thread is still there, so a deleted one leaves. From the archive
          // list: brought back (an update in the active list follows).
          const id = String(item['threadId']);
          const line = this.lines.get(id);
          if (line && item['location'] !== 'archive' && !line.archived) {
            this.lines.set(id, { ...line, archived: true });
            this.deps.heard?.({ ...line, archived: true }, line);
            void this.stillThere(id, socket, generation);
          } else if (line && (item['location'] === 'archive') === line.archived) this.lines.delete(id);
          changed = true;
        } else if (kind === 'synchronized') synced();
      }
      if (changed) {
        this.setState(this.socket?.open ? 'connected' : this.stateNow.kind);
        this.deps.listChanged();
      }
    });
    this.shellStop = shell.stop;
    void shell.ended.then((exit) => {
      if (generation === this.generation && !exit.ok && exit.error !== 'Stopped') socket.close();
    });
    // T3's scheduled tasks (decision 0015 B9): the list as T3 keeps it, each change as it comes.
    const scheduled = socket.stream('scheduledTasks.subscribe', {}, (values) => {
      if (generation !== this.generation) return;
      for (const value of values) {
        const item = value as Record<string, unknown>;
        if (Array.isArray(item['tasks'])) this.scheduled = { tasks: item['tasks'] as unknown[], timeZone: typeof item['timeZone'] === 'string' ? item['timeZone'] : this.scheduled.timeZone };
      }
      this.deps.scheduledChanged?.();
    });
    this.scheduledStop = scheduled.stop;
    await Promise.race([Promise.all([ready, config]), new Promise((resolve) => setTimeout(resolve, 10_000))]);
    // The threads open in Mozel are followed again, each from the last event it had.
    for (const [threadId, mirror] of this.mirrors) {
      mirror.stop = null;
      this.subscribe(threadId, mirror);
    }
  }

  /** A thread that left T3's active list: still T3's (archived), or deleted? Asked of T3; a deleted one leaves Mozel's list. */
  private async stillThere(id: string, socket: T3Socket, generation: number): Promise<void> {
    const found = (await socket.call('orchestration.getThreadProjection', { threadId: id }, 15_000).catch(() => null)) as Record<string, unknown> | null;
    if (generation !== this.generation) return;
    const thread = found && typeof found === 'object' ? ((found['thread'] ?? null) as Record<string, unknown> | null) : null;
    const line = this.lines.get(id);
    if (!line || !line.archived) return;
    if (!thread || thread['deletedAt']) {
      this.lines.delete(id);
      this.deps.removed?.(id, line.title);
    } else this.lines.set(id, { ...lineOf(thread, 'archive')!, archived: true });
    this.deps.listChanged();
  }

  private keepLine(line: T3Line | null): void {
    if (!line) return;
    const before = this.lines.get(line.id);
    this.lines.set(line.id, line);
    this.deps.heard?.(line, before ?? null);
    const followed = this.mirrors.get(line.threadId);
    if (followed?.loaded) this.hold(line.threadId, followed);
    // A quick chat that asks is followed: Mozel answers its web search or fetch itself, and must see the call to know it is one.
    if (line.pending?.blocking && !this.mirrors.has(line.threadId) && isQuickChat(line, this.quickBegun.has(line.threadId))) this.view(line.threadId);
    // A thread nobody follows in Mozel says from the shell that it asks or ended: heard of where the user is.
    if (!before || this.mirrors.has(line.threadId)) return;
    if (!before.pending && line.pending?.blocking) this.deps.attention?.(line.threadId, line.title, 'request');
    // (Not while T3 still waits on work the run left, a sub-agent or an awaited command: done when that ends.)
    else if (before.activity && !line.activity && line.lastRunEnded !== before.lastRunEnded && !line.held) this.deps.attention?.(line.threadId, line.title, line.status === 'failed' ? 'failed' : 'done');
    else if (before.held && !line.held && !line.activity) this.deps.attention?.(line.threadId, line.title, line.status === 'failed' ? 'failed' : 'done');
  }

  /** The projects of T3, with their own names and pictures. */
  projectList(): T3Project[] {
    return [...this.projects.values()].filter((project) => !project.archived);
  }

  projectOfRoot(root: string): T3Project | null {
    return [...this.projects.values()].find((project) => project.root === root && !project.archived) ?? null;
  }

  /** The threads Mozel shows: every thread of T3's that is not archived or removed, in their projects. */
  threads(): Array<T3Line & { root: string; project: T3Project | null }> {
    return [...this.lines.values()]
      .filter((line) => !line.archived && !line.deleted)
      .map((line) => {
        const project = this.projects.get(line.projectId) ?? null;
        return { ...line, project, root: project?.root ?? line.worktreePath ?? '' };
      })
      .filter((line) => line.root !== '');
  }

  owns(threadId: string): boolean {
    const id = t3ThreadIdOf(threadId);
    return id !== null && (this.lines.has(id) || this.mirrors.has(threadId));
  }

  /** Every conversation's line, for the sidebar's marks: the followed ones from their whole thread, the rest from the shell. */
  summaries(): ThreadSummary[] {
    const lines = this.threads();
    // Sub-agents at work: as their lead's followed thread says (a running `subagent` item names the child), or as the
    // child's own line says where it does. A lead's helpers are those, the grains its figure carries.
    const busy = new Set<string>();
    for (const [lead, mirror] of this.mirrors) {
      for (const one of mirror.t3.subagentsAtWork()) {
        if (one.child) {
          busy.add(mozelThreadId(one.child));
          continue;
        }
        // No child named: the newest child of this lead with the item's title.
        const named = lines.filter((line) => line.subagentOf === lead && line.title === one.title && !busy.has(line.threadId)).sort((a, b) => b.createdAt - a.createdAt)[0];
        if (named) busy.add(named.threadId);
      }
    }
    // A child followed in Mozel is read from its whole thread (its shell may lag behind it), the rest from the shell.
    for (const line of lines) {
      if (!line.subagentOf) continue;
      const mirror = this.mirrors.get(line.threadId);
      if ((mirror?.loaded ? summaryOf(mirror.thread) : summaryOfLine(line, '')).status === 'working') busy.add(line.threadId);
    }
    const helpers = new Map<string, number>();
    for (const line of lines) if (line.subagentOf && busy.has(line.threadId)) helpers.set(line.subagentOf, (helpers.get(line.subagentOf) ?? 0) + 1);
    return lines.map((line) => {
      const mirror = this.mirrors.get(line.threadId);
      const cwd = line.worktreePath ?? line.root;
      const at = helpers.get(line.threadId) ?? 0;
      if (!mirror?.loaded) {
        const summary = summaryOfLine(line, cwd);
        return { ...summary, helpers: at, ...(busy.has(line.threadId) && summary.status === 'idle' ? { status: 'working' as const, workingSince: summary.workingSince ?? line.updatedAt } : {}) };
      }
      const summary = summaryOf(mirror.thread);
      // What T3 alone keeps (settled, asleep) is read from its list.
      // (Its time is the later of the two: a change made in T3's list is a change of the conversation.)
      // What it runs on: the provider from the list, the model as the followed thread last heard it (a change made mid-thread).
      // A sub-agent's own thread rests while its lead's run carries its work: it works as its lead says.
      const works = busy.has(line.threadId) && summary.status === 'idle' ? { status: 'working' as const, workingSince: summary.workingSince ?? line.updatedAt } : {};
      return { ...summary, ...works, helpers: Math.max(summary.helpers, at), settled: line.settled, snooze: line.snoozedUntil, title: line.title, limited: summary.limited ?? line.limitedUntil, updatedAt: Math.max(summary.updatedAt, line.updatedAt), runsOn: { agent: line.providerInstanceId, model: mirror.thread.model ?? line.model } };
    });
  }

  /** The facts the sidebar draws a conversation's row from, as a task's (no task of Mozel's is made for them). */
  tasks(tabOf: (threadId: string) => string | null): Task[] {
    return this.threads().map((line) => taskOfLine(line, line.project, tabOf(line.threadId), line.project !== null && this.isScratchProject(line.project)));
  }

  /** T3's "No project", where T3 has one (asked for, or made before and listed): a quick chat's or a page question's home. */
  scratchProject(): T3Project | null {
    return (this.scratchId ? this.projects.get(this.scratchId) : undefined) ?? [...this.projects.values()].find((project) => isScratchProject(project)) ?? null;
  }

  private isScratchProject(project: T3Project): boolean {
    return project.id === this.scratchId || isScratchProject(project);
  }

  /** T3's archived projects, its "No project" left out, as its Archive in a project's settings leaves them. */
  archivedProjects(): T3Project[] {
    return [...this.projects.values()].filter((project) => project.archived && !this.isScratchProject(project));
  }

  /**
   * T3's own Archive of a project (`projects.mutate` with `project.update` and `archived`, as its project settings send
   * it: "Threads and files are kept"), or its Unarchive. T3's list says so a moment later (`project.updated`).
   */
  async archiveProject(projectId: string, archived: boolean): Promise<void> {
    if (!this.projects.has(projectId)) throw new Error('T3 Code does not list this project');
    await this.rpc('projects.mutate', { type: 'project.update', commandId: randomUUID(), projectId, archived });
  }

  /**
   * A project of T3's for a folder made or chosen in Mozel, as T3's own Add project makes one (its folder must be
   * there: Mozel made it first). A folder T3 lists already is left as it is; one it keeps archived is brought back.
   */
  async addProject(root: string, title: string): Promise<void> {
    this.open();
    if (this.projectOfRoot(root)) return;
    const archived = [...this.projects.values()].find((project) => project.root === root && project.archived && !this.isScratchProject(project));
    if (archived) return this.archiveProject(archived.id, false);
    const made = await this.rpc('projects.mutate', { type: 'project.create', commandId: randomUUID(), projectId: randomUUID(), title: title.trim().slice(0, 80) || path.basename(root) || root, workspaceRoot: root, createWorkspaceRootIfMissing: false, defaultModelSelection: null });
    if (strOf(made['id']) === '') throw new Error('T3 Code made no project for the folder');
  }

  /** T3's project delete: its conversations first (archived ones too), then the project; its folder stays. */
  async deleteProject(projectId: string): Promise<void> {
    if (!this.projects.has(projectId)) throw new Error('T3 Code does not list this project');
    await this.rpc('projects.mutate', { type: 'project.delete', commandId: randomUUID(), projectId, force: true });
  }

  /**
   * The facts of a thread as a conversation's, without following it: the followed thread where its history came, else a
   * stand-in made from T3's list (its turns as one or none, whether it works, asks or is settled). For what reads a
   * conversation's state only (a page's own conversation at its tab's close).
   */
  facts(threadId: string): AgentThread | undefined {
    const mirror = this.mirrors.get(threadId);
    if (mirror?.loaded) return mirror.thread;
    const line = this.line(threadId);
    if (!line) return undefined;
    const now = Date.now();
    const thread = this.placeholder(line, this.projects.get(line.projectId)?.root ?? '');
    const working = line.activity !== null && !ENDED.has(line.activity);
    const asked = line.lastRunEnded !== null || line.activity !== null;
    return { ...thread, status: working ? 'working' : 'idle', settled: line.settled, turns: asked ? [{ ...newThread({ id: 'x', presetId: T3_PRESET, driver: thread.driver, cwd: thread.cwd, title: '', access: 'full' }, now).turns[0]!, id: 'line', status: working ? 'running' : 'completed', startedAt: line.workingSince ?? now, endedAt: working ? null : line.lastRunEnded }] : [], requests: line.pending ? [{ id: line.pending.id, kind: 'permission', title: '', detail: '', at: line.pending.at } as unknown as AgentThread['requests'][number]] : [], queue: [] };
  }

  // ----- a thread --------------------------------------------------------------------------------

  private placeholder(line: T3Line, root: string): AgentThread {
    const thread = newThread({ id: line.threadId, presetId: T3_PRESET, driver: driverOfInstance(line.providerInstanceId), cwd: line.worktreePath ?? root, title: line.title, access: 'full' }, Date.now());
    return { ...thread, model: line.model };
  }

  /** The conversation as a page begins to show it; following it begins here (its history comes, then each change). */
  view(threadId: string): { thread: AgentThread; seq: number; capabilities: AgentCapabilities; catalog: AgentCatalog; agent: string } | null {
    const id = t3ThreadIdOf(threadId);
    const line = id ? this.lines.get(id) : undefined;
    let mirror = this.mirrors.get(threadId);
    if (!mirror) {
      if (!line) return null;
      const root = this.projects.get(line.projectId)?.root ?? '';
      mirror = { t3: new T3Thread(), thread: this.placeholder(line, root), seq: 0, stop: null, loaded: false, paging: false, draft: '', stash: '', next: null, viewedAt: Date.now(), inherited: null, inheriting: false };
      // A link request is answered with `peerLinks.answerRequest`, which T3 lets only a session with `access:write` call
      // (a scope Mozel does not ask for): without it the card says to answer in T3 Code.
      mirror.t3.linksAnswerable = this.granted().includes('access:write');
      this.mirrors.set(threadId, mirror);
      this.trim();
    }
    mirror.viewedAt = Date.now();
    if (!mirror.stop) this.subscribe(threadId, mirror);
    // A pick of another provider's model, held for the next message, is what the bar shows (T3's composer shows its draft's).
    const instanceId = mirror.next?.instanceId ?? line?.providerInstanceId ?? mirror.t3.thread?.providerInstanceId ?? '';
    const provider = this.provider(instanceId);
    const catalog = this.catalogOf(provider, mirror.thread.cwd);
    if (instanceId !== '') catalog.provider = { instanceId, name: strOf(provider?.['displayName'], instanceId), mark: strOf(provider?.['driver'], instanceId), pending: mirror.next !== null };
    // The names of every provider's models (a turn before the thread moved ran on another one), where T3 lists any.
    const names: Record<string, string> = {};
    for (const one of this.providers) for (const model of Array.isArray((one as Record<string, unknown>)['models']) ? ((one as Record<string, unknown>)['models'] as Array<Record<string, unknown>>) : []) if (typeof model['slug'] === 'string' && typeof model['name'] === 'string' && !(model['slug'] in names)) names[model['slug']] = model['name'];
    if (Object.keys(names).length > 0) catalog.names = names;
    return { thread: { ...mirror.thread, draft: mirror.draft, stash: mirror.stash }, seq: mirror.seq, capabilities: this.capabilitiesOf(), catalog, agent: `${strOf(provider?.['displayName'], 'Agent')} · T3 Code` };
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

  private capabilitiesOf(): AgentCapabilities {
    // Branching is T3's fork (`thread.fork`); going back to a checkpoint is not offered (T3's own rollback stays T3's).
    // T3's composer: Return steers a run at work (its default `followUpBehavior`), a prompt is at most 120,000 characters
    // (its `PROVIDER_SEND_TURN_MAX_PROMPT_CHARS`), and /clear arms a fresh session for the next message.
    return { steer: true, images: this.serverCapabilities['attachmentUploads'] === true, rewind: false, plan: true, access: ['supervised', 'accept-edits', 'auto', 'full'], refusalWords: true, fork: true, followUp: 'steer', limit: PROMPT_MAX, fresh: 'next' };
  }

  /** A page the agent showed (html_render): its HTML, read at the address T3 signs for it, as its own client reads it. */
  async frame(threadId: string, id: string): Promise<string | null> {
    if (!T3_ATTACHMENT_ID.test(id)) return null;
    const { socket } = this.need(threadId);
    const minted = (await socket.call('assets.createUrl', { resource: { _tag: 'attachment', attachmentId: id, mimeType: 'text/html', disposition: 'inline' } }, 15_000).catch(() => null)) as Record<string, unknown> | null;
    const relative = typeof minted?.['relativeUrl'] === 'string' ? minted['relativeUrl'] : '';
    const origin = this.runtime?.origin;
    if (!origin || !/^\/api\/assets\/[\w.-]+\/[^/\\?#\s]+$/.test(relative)) return null;
    const answer = await this.deps.fetch(`${origin}${relative}`, { method: 'GET', headers: {} }).catch(() => null);
    if (!answer?.ok) return null;
    const text = await answer.text();
    return text.length <= 8 * 1024 * 1024 ? text : null;
  }

  /** The plan's limits of the provider the thread runs on, as T3 last said them (`usageLimits` on its provider). */
  limits(threadId: string): HostLimits | null {
    const id = t3ThreadIdOf(threadId);
    const line = id ? this.lines.get(id) : undefined;
    const mirror = this.mirrors.get(threadId);
    const provider = this.provider(line?.providerInstanceId ?? mirror?.t3.thread?.providerInstanceId ?? '');
    return limitsOfT3(provider?.['usageLimits'], mirror?.thread.model ?? line?.model ?? null);
  }

  private provider(instanceId: string): Record<string, unknown> | null {
    return (this.providers.find((one) => (one as Record<string, unknown>)['instanceId'] === instanceId) as Record<string, unknown> | undefined) ?? null;
  }

  /**
   * What the thread's provider offers, as T3 says it: its models, each with the efforts it takes; its commands and skills
   * for the thread's folder (T3 scans each workspace: `workspaceSnapshots`, by cwd), else the machine-wide ones.
   */
  private catalogOf(provider: Record<string, unknown> | null, cwd = ''): AgentCatalog {
    const models: AgentModel[] = (Array.isArray(provider?.['models']) ? (provider['models'] as Array<Record<string, unknown>>) : []).map((model) => {
      const descriptors = Array.isArray((model['capabilities'] as Record<string, unknown> | undefined)?.['optionDescriptors']) ? ((model['capabilities'] as Record<string, unknown>)['optionDescriptors'] as Array<Record<string, unknown>>) : [];
      const effort = descriptors.find((one) => EFFORT_OPTIONS.includes(String(one['id'])));
      return { id: strOf(model['slug']), name: strOf(model['name'], strOf(model['slug'])), says: '', efforts: Array.isArray(effort?.['options']) ? (effort['options'] as Array<Record<string, unknown>>).map((one) => String(one['id'])) : [] };
    });
    const snapshots = Array.isArray(provider?.['workspaceSnapshots']) ? (provider['workspaceSnapshots'] as Array<Record<string, unknown>>) : [];
    const snapshot = cwd !== '' ? (snapshots.find((one) => one['cwd'] === cwd) ?? null) : null;
    const rawCommands = Array.isArray(snapshot?.['slashCommands']) ? (snapshot['slashCommands'] as Array<Record<string, unknown>>) : Array.isArray(provider?.['slashCommands']) ? (provider['slashCommands'] as Array<Record<string, unknown>>) : [];
    const commands = rawCommands.map((one) => ({ name: strOf(one['name']), says: strOf(one['description']), hint: strOf((one['input'] as Record<string, unknown> | undefined)?.['hint'], strOf(one['argumentHint'])) })).filter((one) => one.name !== '');
    const rawSkills = Array.isArray(snapshot?.['skills']) ? (snapshot['skills'] as Array<Record<string, unknown>>) : Array.isArray(provider?.['skills']) ? (provider['skills'] as Array<Record<string, unknown>>) : [];
    // As T3's `$` menu lists them: the ones the user may invoke (`userInvocable: false` is the agent's alone), enabled, each name once.
    const seen = new Set<string>();
    const skills: AgentSkill[] = rawSkills
      .filter((one) => one['enabled'] !== false && one['userInvocable'] !== false && strOf(one['name']) !== '' && !seen.has(strOf(one['name'])) && seen.add(strOf(one['name'])))
      .map((one) => ({ name: strOf(one['name']), says: strOf(one['shortDescription'], strOf(one['description'])), scope: strOf(one['scope']) }));
    return { models: models.filter((model) => model.id !== ''), commands, skills, modes: [], version: typeof provider?.['version'] === 'string' ? provider['version'] : null };
  }

  private subscribe(threadId: string, mirror: Mirror): void {
    const socket = this.socket;
    const id = t3ThreadIdOf(threadId);
    if (!socket?.open || !id) return;
    const generation = this.generation;
    const stream = socket.stream('orchestration.subscribeThread', { threadId: id, afterSequence: mirror.loaded ? mirror.t3.sequence : 0, requestCompletionMarker: true, acceptBoundedSnapshot: true }, (values) => {
      if (generation !== this.generation || this.mirrors.get(threadId) !== mirror) return;
      for (const value of values) this.took(threadId, mirror, value);
    });
    mirror.stop = stream.stop;
  }

  private took(threadId: string, mirror: Mirror, value: unknown): void {
    const item = value as Record<string, unknown>;
    if (item['kind'] === 'snapshot') {
      const events = mirror.t3.snapshot(item['projection'], typeof item['snapshotSequence'] === 'number' ? item['snapshotSequence'] : 0);
      this.rebuild(threadId, mirror, events);
      if (mirror.t3.unseenAfterSnapshot()) this.applyQuiet(mirror, { type: 'unseen' });
      else this.applyQuiet(mirror, { type: 'seen' });
      mirror.loaded = true;
      this.tellAgain(threadId, mirror);
      this.hold(threadId, mirror);
      // A long thread opens on its last turns; the older ones are read behind it, a page at a time.
      if (item['hasMoreHistory'] === true && typeof item['historyCursor'] === 'string') void this.readHistory(threadId, mirror, item['historyCursor']);
      const fork = mirror.t3.thread?.forkedFrom ?? null;
      if (fork && !mirror.inherited && !mirror.inheriting) void this.inherit(threadId, mirror, fork);
      void this.fillOutputs(threadId, mirror);
      this.deps.listChanged();
      return;
    }
    const before = mirror.thread;
    for (const event of mirror.t3.take(value)) if (!this.allowsItself(threadId, mirror, event)) this.apply(threadId, mirror, event);
    if (mirror.thread !== before) {
      // A run that ended while T3 waits on work it left (a sub-agent, an awaited command) is at work still.
      this.hold(threadId, mirror);
      void this.fillOutputs(threadId, mirror);
      this.heard(threadId, before, mirror.thread);
    }
  }

  /** The followed thread works while T3 waits on work its run left (the shell's `pendingBackgroundTasks`), in T3's words. */
  private hold(threadId: string, mirror: Mirror): void {
    const id = t3ThreadIdOf(threadId);
    const held = (id ? this.lines.get(id)?.held : null) ?? null;
    const was = mirror.held ?? null;
    const event = heldStatus(mirror.thread, held, was);
    mirror.held = held;
    if (event) this.apply(threadId, mirror, event);
    if (was !== null && held === null && mirror.thread.turns.at(-1)?.status !== 'running') this.deps.attention?.(threadId, mirror.thread.title, 'done');
  }

  /** A thread made anew from its entities: what the page holds is no longer what main holds, so it reads it again. */
  private rebuild(threadId: string, mirror: Mirror, events: AgentEvent[]): void {
    const line = this.lines.get(t3ThreadIdOf(mirror.thread.id) ?? '');
    let thread = line ? this.placeholder(line, this.projects.get(line.projectId)?.root ?? mirror.thread.cwd) : { ...mirror.thread, entries: [], turns: [], requests: [], queue: [], todos: [] };
    for (const event of events) if (!this.allowsItself(threadId, mirror, event)) thread = reduceThread(thread, event, Date.now());
    // A branch: what was said before it stands first, as T3's own client shows it.
    if (mirror.inherited) thread = { ...thread, turns: [...mirror.inherited.turns, ...thread.turns], entries: [...mirror.inherited.entries, ...thread.entries] };
    mirror.thread = thread;
  }

  /**
   * The parent of a branch, read once (its snapshot and its older pages, as a thread of its own is read), and cut at the
   * fork's run: its turns and entries up to there are the branch's first, as T3's own client shows a fork.
   */
  private async inherit(threadId: string, mirror: Mirror, fork: { threadId: string; runId: string }): Promise<void> {
    const socket = this.socket;
    if (!socket?.open) return;
    mirror.inheriting = true;
    try {
      const parent = new T3Thread();
      const first = await new Promise<Record<string, unknown> | null>((resolve) => {
        const timer = setTimeout(() => {
          stream.stop();
          resolve(null);
        }, 15_000);
        const stream = socket.stream('orchestration.subscribeThread', { threadId: fork.threadId, afterSequence: 0, requestCompletionMarker: true, acceptBoundedSnapshot: true }, (values) => {
          const snap = values.find((value) => (value as Record<string, unknown>)['kind'] === 'snapshot') as Record<string, unknown> | undefined;
          if (!snap) return;
          clearTimeout(timer);
          stream.stop();
          resolve(snap);
        });
      });
      if (!first || this.mirrors.get(threadId) !== mirror) return;
      let events = parent.snapshot(first['projection'], typeof first['snapshotSequence'] === 'number' ? first['snapshotSequence'] : 0);
      let next: string | null = first['hasMoreHistory'] === true && typeof first['historyCursor'] === 'string' ? first['historyCursor'] : null;
      for (let page = 0; next && page < HISTORY_PAGES_MAX; page += 1) {
        const body = (await this.httpGet(`/api/orchestration/threads/${encodeURIComponent(fork.threadId)}/history?cursor=${encodeURIComponent(next)}`)) as Record<string, unknown> | null;
        if (!body) break;
        events = parent.addHistory(Array.isArray(body['items']) ? (body['items'] as unknown[]) : []);
        next = body['hasMoreHistory'] === true && typeof body['nextCursor'] === 'string' ? body['nextCursor'] : null;
      }
      const now = Date.now();
      let source = newThread({ id: mozelThreadId(fork.threadId), presetId: T3_PRESET, driver: mirror.thread.driver, cwd: mirror.thread.cwd, title: '', access: 'full' }, now);
      for (const event of events) source = reduceThread(source, event, now);
      const forkTurn = parent.turnOf(fork.runId);
      const at = source.turns.findIndex((turn) => turn.id === forkTurn);
      const kept = (at === -1 ? source.turns : source.turns.slice(0, at + 1)).map((turn) => (turn.status === 'running' ? { ...turn, status: 'completed' as const, endedAt: turn.endedAt ?? now } : turn));
      const ids = new Set(kept.map((turn) => turn.id));
      if (this.mirrors.get(threadId) !== mirror) return;
      mirror.inherited = { turns: kept, entries: source.entries.filter((entry) => ids.has(entry.turn)) };
      mirror.thread = { ...mirror.thread, turns: [...kept, ...mirror.thread.turns], entries: [...mirror.inherited.entries, ...mirror.thread.entries] };
      this.tellAgain(threadId, mirror);
      this.deps.listChanged();
    } catch (error) {
      console.warn('[t3] what a branch came from could not be read:', error instanceof Error ? error.message : error);
    } finally {
      mirror.inheriting = false;
    }
  }

  /**
   * A quick chat's web search or web fetch (shared/quick-chat.ts): Mozel allows it itself, once, and the request
   * never stands in the conversation (no card, no "waits"); its call shows in the turn as any web search does. Any other
   * request, and any request of another thread, is the user's to answer. Should the answer not reach T3, the request is
   * shown after all, so that the run never waits on a card nobody sees.
   */
  private allowsItself(threadId: string, mirror: Mirror, event: AgentEvent): boolean {
    if (event.type !== 'request' || !quickChatAllows(event.request)) return false;
    if (!isQuickChat(this.line(threadId), this.quickBegun.has(threadId))) return false;
    const key = `${threadId}\u0000${event.request.id}`;
    if (this.allowedHere.has(key)) return true;
    this.allowedHere.add(key);
    this.answer(threadId, { requestId: event.request.id, choice: 'allow' }).catch((error: unknown) => {
      console.warn('[t3] a quick chat’s web request could not be allowed:', error instanceof Error ? error.message : error);
      if (this.mirrors.get(threadId) === mirror && mirror.t3.requestOf(event.request.id)) this.apply(threadId, mirror, event);
    });
    return true;
  }

  private tellAgain(threadId: string, mirror: Mirror): void {
    // A number skipped: the page's own copy (renderer/lib/threads.ts) reads the whole thread again.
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
  }

  private heard(threadId: string, before: AgentThread, after: AgentThread): void {
    if (after.requests.length > before.requests.length) this.deps.attention?.(threadId, after.title, 'request');
    const last = after.turns.at(-1);
    // (Done waits while T3 still waits on work the run left: `hold` says it when that ends.)
    if (last && last.status !== 'running' && before.turns.at(-1)?.status === 'running' && (last.status === 'failed' || !this.mirrors.get(threadId)?.held)) this.deps.attention?.(threadId, after.title, last.status === 'failed' ? 'failed' : 'done');
    if (JSON.stringify(summaryOf(before)) !== JSON.stringify(summaryOf(after))) this.deps.listChanged();
  }

  private async readHistory(threadId: string, mirror: Mirror, cursor: string): Promise<void> {
    if (mirror.paging || !this.credential || !this.runtime) return;
    mirror.paging = true;
    try {
      let next: string | null = cursor;
      for (let page = 0; next && page < HISTORY_PAGES_MAX && this.mirrors.get(threadId) === mirror; page += 1) {
        const body = (await this.httpGet(`/api/orchestration/threads/${encodeURIComponent(t3ThreadIdOf(threadId) ?? '')}/history?cursor=${encodeURIComponent(next)}`)) as Record<string, unknown> | null;
        if (!body) break;
        const rows = Array.isArray(body['items']) ? (body['items'] as unknown[]) : [];
        this.rebuild(threadId, mirror, mirror.t3.addHistory(rows));
        this.tellAgain(threadId, mirror);
        next = body['hasMoreHistory'] === true && typeof body['nextCursor'] === 'string' ? body['nextCursor'] : null;
      }
    } catch (error) {
      console.warn('[t3] older history could not be read:', error instanceof Error ? error.message : error);
    } finally {
      mirror.paging = false;
    }
  }

  /** The output of commands T3 left out of the stream (`outputOmitted`), asked for one at a time. */
  private readonly asked = new Set<string>();
  private async fillOutputs(threadId: string, mirror: Mirror): Promise<void> {
    const id = t3ThreadIdOf(threadId);
    if (!id || !this.socket?.open) return;
    for (const itemId of mirror.t3.omittedOutputs()) {
      if (this.asked.has(itemId)) continue;
      this.asked.add(itemId);
      const item = await this.socket.call('orchestration.getTurnItem', { threadId: id, itemId }, 15_000).catch(() => null);
      const found = item && typeof item === 'object' ? ((item as Record<string, unknown>)['item'] ?? item) : null;
      if (!found || this.mirrors.get(threadId) !== mirror) continue;
      for (const event of mirror.t3.filledOutput(found)) this.apply(threadId, mirror, event);
    }
  }

  private async httpGet(route: string): Promise<unknown> {
    const credential = this.credential;
    const origin = this.runtime?.origin;
    if (!credential || !origin) return null;
    const url = `${origin}${route}`;
    const headers: Record<string, string> = { accept: 'application/json', 'x-t3-orchestration-protocol': String(T3_PROTOCOL) };
    if (credential.kind === 'dpop' && credential.key) {
      headers['authorization'] = `DPoP ${credential.token}`;
      headers['dpop'] = dpopProof(credential.key, 'GET', url, credential.token);
    } else headers['authorization'] = `Bearer ${credential.token}`;
    const answer = await this.deps.fetch(url, { method: 'GET', headers });
    return answer.ok ? answer.json() : null;
  }

  // ----- what the user does in Mozel -------------------------------------------------------------

  private need(threadId: string): { id: string; mirror: Mirror | undefined; socket: T3Socket } {
    const id = t3ThreadIdOf(threadId);
    if (!id) throw new Error('Not a thread of T3 Code');
    const socket = this.socket;
    if (!socket?.open) throw new Error('T3 Code is not connected: open T3 Code, and Mozel connects by itself');
    return { id, mirror: this.mirrors.get(threadId), socket };
  }

  private command(socket: T3Socket, command: Record<string, unknown>): Promise<unknown> {
    return socket.call('orchestration.dispatchCommand', { commandId: randomUUID(), ...command });
  }

  /**
   * A message of the user's: into the run at work when asked to steer, after it otherwise; a new run at rest. One that
   * begins a fresh session (`/clear` armed it) carries T3's `freshContext` and never steers (T3's own composer queues it).
   */
  async send(threadId: string, message: { text: string; steer: boolean; images?: ReadonlyArray<{ mediaType: string; data: string }>; context?: unknown; fresh?: boolean }): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const over = message.text.length - PROMPT_MAX;
    if (over > 0) throw new Error(`Prompt is ${over.toLocaleString('en-US')} ${over === 1 ? 'character' : 'characters'} over the ${PROMPT_MAX.toLocaleString('en-US')}-character limit. Shorten or split it before sending.`);
    const messageId = randomUUID();
    const steer = message.steer && message.fresh !== true;
    const attachments = await this.upload(socket, id, messageId, message.images ?? []);
    const active = mirror?.t3.activeRun() ?? null;
    const modelSelection = mirror?.next ? { instanceId: mirror.next.instanceId, model: mirror.next.model, options: mirror.next.options } : undefined;
    await this.command(socket, {
      type: 'message.dispatch',
      createdBy: 'user',
      creationSource: 'web',
      threadId: id,
      messageId,
      text: message.text,
      attachments,
      ...(message.context ? { context: message.context } : {}),
      ...(modelSelection ? { modelSelection } : {}),
      ...(message.fresh === true ? { freshContext: true } : {}),
      // T3's own composer: "auto" at rest or while it works (T3 decides by its settings), "steer" into the run at work.
      ...(active && steer ? { deliveryIntent: 'steer', dispatchMode: { type: 'steer_active', targetRunId: active } } : active ? { dispatchMode: { type: 'queue_after_active' } } : { deliveryIntent: 'auto', dispatchMode: { type: 'start_immediately' } }),
    });
    if (mirror) {
      mirror.next = null;
      mirror.draft = '';
    }
  }

  /**
   * Pictures that go with a message, kept by T3 as its own attachments first (`assets.persistChatAttachments`, as T3's
   * own composer does, also before the thread exists): what the message then names is T3's, and shows in its clients.
   */
  private async upload(socket: T3Socket, threadId: string, messageId: string, images: ReadonlyArray<{ mediaType: string; data: string; name?: string; source?: Record<string, unknown> }>): Promise<unknown[]> {
    if (images.length === 0) return [];
    const ending: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
    // A `source` of kind snap-shot makes the picture T3's SnapShot (contracts' `UploadChatImageAttachment.source`): its clients show a chip with the app's name, the agent reads its text.
    const answer = (await socket.call('assets.persistChatAttachments', {
      threadId,
      messageId,
      attachments: images.map((image, index) => ({ type: 'image', name: image.name ?? `picture-${index + 1}.${ending[image.mediaType] ?? 'png'}`, mimeType: image.mediaType, sizeBytes: Buffer.from(image.data, 'base64').length, dataUrl: `data:${image.mediaType};base64,${image.data}`, ...(image.source ? { source: image.source } : {}) })),
    })) as Record<string, unknown> | null;
    return Array.isArray(answer?.['attachments']) ? (answer['attachments'] as unknown[]) : [];
  }

  /**
   * A picture that came with one of the user's messages: T3 signs a short-lived address for it (`assets.createUrl`, as
   * its own client asks when it draws the message), and the bytes are read from there for the page. Nothing is kept.
   */
  async image(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null> {
    if (!T3_ATTACHMENT_ID.test(name)) return null;
    const { socket } = this.need(threadId);
    const minted = (await socket.call('assets.createUrl', { resource: { _tag: 'attachment', attachmentId: name, disposition: 'inline' } }, 15_000).catch(() => null)) as Record<string, unknown> | null;
    const relative = typeof minted?.['relativeUrl'] === 'string' ? minted['relativeUrl'] : '';
    const origin = this.runtime?.origin;
    // Only an address of T3's assets on T3's own origin (contracts' AssetCreateUrlResult.relativeUrl).
    if (!origin || !/^\/api\/assets\/[\w.-]+\/[^/\\?#\s]+$/.test(relative)) return null;
    const answer = await this.deps.fetch(`${origin}${relative}`, { method: 'GET', headers: {} }).catch(() => null);
    return answer?.ok ? pictureOf(answer) : null;
  }

  /** Stops the run at work (T3's Stop: the thread's when it can, else the run's). */
  async interrupt(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const run = mirror?.t3.activeRun() ?? null;
    // A run that did not stop when asked: Stop again forces it, as T3's own Force stop does (named, so that a newer run is
    // never the one stopped), where T3 says it can.
    const stuck = mirror?.t3.unresponsiveRun() ?? null;
    if (stuck && this.serverCapabilities['threadForceStop'] === true) {
      await this.rpc('orchestration.forceStopThread', { threadId: id, runId: stuck });
      return;
    }
    if (this.serverCapabilities['threadStop'] === true || !run) await this.command(socket, { type: 'thread.stop', threadId: id });
    else await this.command(socket, { type: 'run.interrupt', threadId: id, runId: run });
  }

  /**
   * The user's answer to a secret the agent asked for through T3 (`secret_request`, docs/SECURITY.md "Secrets an agent
   * asks for"): the values typed on its card, or null for Decline, sent once with T3's own `secrets.answerRequest` and
   * nowhere else. Nothing here keeps them: no field, no log, no event, and a failure says only T3's known words (never
   * the call's cause, which holds the request). Only a card that waits in this conversation is answered.
   */
  async answerSecret(threadId: string, requestId: string, values: ReadonlyArray<{ key: string; value: string }> | null): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const card = mirror?.t3.cardOf(requestId) ?? null;
    if (!mirror || !card || card['type'] !== 'secret_request') throw new Error('That request is no longer open');
    const fields = mirror.thread.requests.find((one) => one.id === requestId);
    if (fields?.kind !== 'secret') throw new Error('That request is no longer open');
    const answer = secretAnswer(fields.fields, values);
    if (!answer) throw new Error('Fill in every field first');
    try {
      await socket.call('secrets.answerRequest', { threadId: id, turnItemId: String(card['id']), answer }, 30_000, true);
    } catch (error) {
      // No cause on purpose: T3's failure may quote the request, and with it the value (docs/SECURITY.md).
      // eslint-disable-next-line preserve-caught-error
      throw new Error(cardFailureWords(error instanceof T3CallError ? error.cause : null));
    }
  }

  /** The user's answer to a request in the turn: an approval (with words where T3 takes them), a question, a plan. */
  async answer(threadId: string, answer: AgentAnswer): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    if (!mirror) throw new Error('This conversation is not open');
    const plan = mirror.t3.planOf(answer.requestId);
    if (plan !== null) {
      if (answer.choice === 'deny') return;
      // Building a plan, as T3's own "Implement": out of plan mode, and the plan named with the message.
      await this.command(socket, { type: 'thread.interaction-mode.set', threadId: id, interactionMode: 'default' });
      await this.command(socket, { type: 'message.dispatch', createdBy: 'user', creationSource: 'web', threadId: id, messageId: randomUUID(), text: answer.plan ?? 'Implement the plan.', attachments: [], sourcePlanRef: { threadId: id, planId: plan }, deliveryIntent: 'auto', dispatchMode: { type: 'start_immediately' } });
      return;
    }
    // A report for the T3 team, or a link to another machine: T3's own calls for them. A secret never comes this
    // way: its value has a channel of its own (`answerSecret`), and a decline of it goes there too.
    const card = mirror.t3.cardOf(answer.requestId);
    if (card) {
      const base = { threadId: id, turnItemId: String(card['id']) };
      const call = (method: string, payload: Record<string, unknown>): Promise<unknown> =>
        socket.call(method, payload, 30_000).catch((error: unknown) => {
          throw new Error(cardFailureWords(error instanceof T3CallError ? error.cause : null));
        });
      if (card['type'] === 'feedback_request') {
        if (answer.choice === 'allow') await call('agentFeedback.answerRequest', { ...base, answer: 'send', includeConversation: answer.option === 'include-conversation' });
        else await call('agentFeedback.answerRequest', { ...base, answer: 'decline' });
        return;
      }
      if (card['type'] === 'link_request' && answer.choice === 'deny') {
        if (!mirror.t3.linksAnswerable) throw new Error('T3 Code did not let Mozel answer this: answer it in T3 Code');
        await call('peerLinks.answerRequest', { ...base, answer: { type: 'decline' } });
        return;
      }
      throw new Error(card['type'] === 'link_request' ? 'Link a machine in T3 Code: Mozel does not make links between machines' : 'Answer this on its card');
    }
    const request = mirror.t3.requestOf(answer.requestId);
    if (!request) throw new Error('That request is no longer open');
    const requestId = String(request['id']);
    // A question put away unanswered (its card's Dismiss): T3's own command for it.
    if (String(request['kind']) === 'user_input' && answer.choice === 'deny' && !answer.answers) {
      await this.command(socket, { type: 'thread.user-input.dismiss', threadId: id, requestId });
      return;
    }
    if (answer.answers) {
      const item = mirror.thread.requests.find((one) => one.id === answer.requestId);
      const questions = item?.kind === 'question' ? item.questions : [];
      const answers: Record<string, string | string[]> = {};
      for (const [questionId, labels] of Object.entries(answer.answers)) {
        const question = questions.find((one) => one.id === questionId);
        if (!question) continue;
        // T3 takes an option's value where it gave one (its labels otherwise), a list for a question of several.
        answers[mirror.t3.questionIdOf(answer.requestId, question.id)] = question.multi ? labels.map((label) => mirror.t3.optionValue(answer.requestId, question.id, label)) : mirror.t3.optionValue(answer.requestId, question.id, labels[0] ?? '');
      }
      await this.command(socket, { type: 'runtime-request.respond', threadId: id, requestId, answers });
      return;
    }
    // The slider's stops are T3's decisions: Once accepts, This session accepts for the session, Always accepts always.
    const decision = answer.option && ['accept', 'acceptForSession', 'acceptAlways', 'decline', 'cancel'].includes(answer.option) ? answer.option : answer.reach === 'everywhere' || answer.reach === 'project' ? 'acceptAlways' : answer.choice === 'allow-session' || answer.reach === 'conversation' ? 'acceptForSession' : answer.choice === 'deny' ? 'decline' : 'accept';
    const feedback = answer.text && answer.text.trim() !== '' && mirror.t3.takesFeedback(answer.requestId) ? answer.text.trim() : undefined;
    await this.command(socket, { type: 'runtime-request.respond', threadId: id, requestId, decision, ...(feedback ? { feedback } : {}) });
    // Where T3 takes no words with a refusal, they go into the run at work (T3's composer steers them: a send over an
    // approval redirects the agent now), as the next message where none is.
    if (answer.text && answer.text.trim() !== '' && !feedback && decision === 'decline') await this.send(threadId, { text: answer.text.trim(), steer: true });
  }

  /**
   * What the bar changes: the model, its effort, what it may do, whether it plans. A model of another provider (`instance`)
   * is held for the next message, as T3's composer holds it; a model of the thread's own provider, or its effort, is set
   * at once (`thread.model-selection.set`) and drops a held pick.
   */
  async configure(threadId: string, patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; instance?: string }): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const line = this.lines.get(id);
    if (patch.access) await this.command(socket, { type: 'thread.runtime-mode.set', threadId: id, runtimeMode: MODE_OF_ACCESS[patch.access] });
    if (patch.plan !== undefined) await this.command(socket, { type: 'thread.interaction-mode.set', threadId: id, interactionMode: patch.plan ? 'plan' : 'default' });
    const own = line?.providerInstanceId ?? mirror?.t3.thread?.providerInstanceId ?? 'claudeAgent';
    // An effort alone goes with the model shown (a held pick's); a model without an instance is of the thread's own provider.
    const target = patch.instance ?? (patch.model !== undefined ? own : (mirror?.next?.instanceId ?? own));
    if (target !== own && (patch.model !== undefined || patch.effort !== undefined || patch.instance !== undefined)) {
      if (!mirror) throw new Error('Open the conversation first');
      // T3's words where the thread cannot move (getStartedThreadModelChangeBlockReason).
      if (!mirror.t3.providerHandoff()) throw new Error('Start a new chat to switch providers: this thread does not support switching providers after it has started');
      const provider = this.offeredProviders().find((one) => one.instanceId === target) ?? null;
      if (!provider) throw new Error('T3 Code does not offer that provider now: it is off, not ready or unavailable');
      const held = mirror.next?.instanceId === target ? mirror.next : null;
      const model = patch.model ?? held?.model ?? this.defaultModelOf(target);
      if (!model || !provider.models.some((one) => one.id === model)) throw new Error(`${provider.name} has no such model in T3 Code`);
      const effort = patch.effort === undefined ? (held && held.model === model ? effortOf(held.options) : null) : patch.effort;
      const effortId = effort ? this.effortIdOf(target, model) : null;
      mirror.next = { instanceId: target, model, options: effort && effortId ? [{ id: effortId, value: effort }] : [] };
      this.apply(threadId, mirror, { type: 'settings', model, effort: effort && effortId ? effort : null });
      return;
    }
    // Back on the thread's own provider: the held pick goes (T3's composer replaces its draft's selection).
    const dropped = mirror?.next ?? null;
    if (mirror && dropped && (patch.model !== undefined || patch.instance !== undefined)) {
      mirror.next = null;
      const facts = mirror.t3.thread;
      this.apply(threadId, mirror, { type: 'settings', model: facts?.model ?? line?.model ?? null, effort: effortOf(facts?.options ?? []) });
    }
    if (patch.model !== undefined || patch.effort !== undefined) {
      const facts = mirror?.t3.thread;
      const model = patch.model === undefined ? (facts?.model ?? line?.model ?? null) : patch.model;
      if (!model) return;
      const options = (facts?.options ?? []).filter((one) => !EFFORT_OPTIONS.includes(one.id));
      const effortId = this.effortIdOf(line?.providerInstanceId ?? facts?.providerInstanceId ?? '', model);
      const effort = patch.effort === undefined ? effortOf(facts?.options ?? []) : patch.effort;
      if (effort && effortId) options.push({ id: effortId, value: effort });
      await this.command(socket, { type: 'thread.model-selection.set', threadId: id, modelSelection: { instanceId: line?.providerInstanceId ?? facts?.providerInstanceId ?? 'claudeAgent', model, options } });
    }
  }

  /**
   * What T3 offers Mozel's own AI (shared/mozel-ai.ts; `AgentHost.modelCatalog`): every provider instance that is enabled
   * and ready, with its models as T3 lists them (slug, name, other names, the default, the efforts of its option).
   */
  modelCatalog(): HostModelCatalog {
    const providers = this.providers
      .map((one) => one as Record<string, unknown>)
      .filter((one) => one['enabled'] === true && one['status'] === 'ready' && typeof one['instanceId'] === 'string')
      .map((one) => {
        const models = (Array.isArray(one['models']) ? (one['models'] as Array<Record<string, unknown>>) : [])
          .filter((model) => typeof model['slug'] === 'string')
          .map((model) => {
            const descriptors = Array.isArray((model['capabilities'] as Record<string, unknown> | undefined)?.['optionDescriptors']) ? ((model['capabilities'] as Record<string, unknown>)['optionDescriptors'] as Array<Record<string, unknown>>) : [];
            const effort = descriptors.find((descriptor) => EFFORT_OPTIONS.includes(String(descriptor['id'])));
            return {
              id: strOf(model['slug']),
              name: strOf(model['name'], strOf(model['slug'])),
              aliases: Array.isArray(model['aliases']) ? (model['aliases'] as unknown[]).map(String) : [],
              isDefault: model['isDefault'] === true,
              efforts: Array.isArray(effort?.['options']) ? (effort['options'] as Array<Record<string, unknown>>).map((option) => String(option['id'])) : [],
            };
          });
        return { instanceId: strOf(one['instanceId']), name: strOf(one['displayName'], strOf(one['instanceId'])), models };
      });
    return { hostId: this.id, name: this.name, why: null, providers };
  }

  /**
   * The other providers the thread can move to, as T3's composer offers them where the thread supports a handoff
   * (`supportsProviderSwitchingViaHandoff`: its picker is not locked to the thread's provider then): every instance that
   * is enabled, ready and not unavailable, with its models; the one the bar shows left out (its models are the chip's own).
   * Where the thread cannot move, T3's words for it.
   */
  providerChoices(threadId: string): AgentProviderChoices {
    const id = t3ThreadIdOf(threadId);
    const mirror = this.mirrors.get(threadId);
    if (!id || !mirror?.loaded) return { offered: [], why: null };
    if (!mirror.t3.providerHandoff()) return { offered: [], why: 'Start a new chat to switch providers' };
    const shown = mirror.next?.instanceId ?? this.lines.get(id)?.providerInstanceId ?? mirror.t3.thread?.providerInstanceId ?? '';
    return { offered: this.offeredProviders().filter((one) => one.instanceId !== shown), why: null };
  }

  /** Every provider instance T3's picker lets a thread move to: enabled, ready, not unavailable, with models. */
  private offeredProviders(): AgentProviderChoices['offered'] {
    return this.providers
      .map((one) => one as Record<string, unknown>)
      .filter((one) => one['enabled'] === true && one['status'] === 'ready' && one['availability'] !== 'unavailable' && typeof one['instanceId'] === 'string')
      .map((one) => ({ instanceId: strOf(one['instanceId']), name: strOf(one['displayName'], strOf(one['instanceId'])), mark: strOf(one['driver'], strOf(one['instanceId'])), models: this.catalogOf(one).models }))
      .filter((one) => one.models.length > 0);
  }

  /** The model T3 names as a provider's default (`isDefault`), else its first. */
  private defaultModelOf(instanceId: string): string | null {
    const models = Array.isArray(this.provider(instanceId)?.['models']) ? (this.provider(instanceId)!['models'] as Array<Record<string, unknown>>) : [];
    const found = models.find((one) => one['isDefault'] === true) ?? models[0];
    return typeof found?.['slug'] === 'string' ? found['slug'] : null;
  }

  private effortIdOf(instanceId: string, model: string): string | null {
    const provider = this.provider(instanceId);
    const found = (Array.isArray(provider?.['models']) ? (provider['models'] as Array<Record<string, unknown>>) : []).find((one) => one['slug'] === model);
    const descriptors = Array.isArray((found?.['capabilities'] as Record<string, unknown> | undefined)?.['optionDescriptors']) ? ((found!['capabilities'] as Record<string, unknown>)['optionDescriptors'] as Array<Record<string, unknown>>) : [];
    return (descriptors.find((one) => EFFORT_OPTIONS.includes(String(one['id'])))?.['id'] as string | undefined) ?? null;
  }

  async rename(threadId: string, title: string): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.metadata.update', threadId: id, title: title.trim().slice(0, 200) || 'New thread' });
  }

  /** Mozel's settle is T3's (done with, kept, out of the list): closing a thread's tab in Mozel settles it in both. */
  async settle(threadId: string, settled: boolean): Promise<void> {
    const { id, socket } = this.need(threadId);
    // (T3's unsettle names who asked: the server refuses it without `reason`.)
    await this.command(socket, settled ? { type: 'thread.settle', threadId: id } : { type: 'thread.unsettle', threadId: id, reason: 'user' });
  }

  async archive(threadId: string): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.archive', threadId: id });
  }

  /** Back from T3's archive (its Archived list): the thread stands in both lists again. */
  async unarchive(threadId: string): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.unarchive', threadId: id });
  }

  /** Gone for good from T3 (its Delete): asked first by the caller, in Mozel's own question. */
  async remove(threadId: string): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.delete', threadId: id });
  }

  /**
   * Put to sleep until `until` (T3's Snooze, with T3's own presets or a time of the user's), or woken (`null`, T3's Wake):
   * T3 keeps the time and wakes it, so every client sleeps and wakes together.
   */
  async snooze(threadId: string, until: number | null): Promise<void> {
    const { id, socket } = this.need(threadId);
    if (until === null) await this.command(socket, { type: 'thread.unsnooze', threadId: id, reason: 'user' });
    else {
      if (until <= Date.now()) throw new Error('A snooze ends after now');
      await this.command(socket, { type: 'thread.snooze', threadId: id, snoozedUntil: new Date(until).toISOString() });
    }
  }

  /** T3's snooze presets for now, as its own menu would show them (its settings' presets, else its defaults). */
  snoozeTimes(now = Date.now()): T3SnoozeTime[] {
    return t3SnoozeTimes(this.settings['snoozePresets'], now);
  }

  /** Pinned in T3 (its Pin thread: at the top of its list, in every client), or unpinned. */
  async pin(threadId: string, pinned: boolean): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: pinned ? 'thread.pin' : 'thread.unpin', threadId: id });
  }

  /** T3's Mark unread: its last visit is moved before its last run's end, so every client shows it unread. */
  async markUnread(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.mark-unread', threadId: id });
    if (mirror) this.apply(threadId, mirror, { type: 'unseen' });
  }

  /** Whether T3 settles the thread by itself as its settings say (its menu's Auto-settle behavior: Follow settings / Never). */
  async autoSettle(threadId: string, enabled: boolean): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.auto-settle.set', threadId: id, enabled });
  }

  /**
   * A new thread of T3's branched off this one (T3's fork): off a turn, from the run before it (what was said up to that
   * message); off no turn, from the thread's latest stable point (everything so far). Named after the one it came from.
   * Returns Mozel's id of the new thread; its row comes when T3's list names it.
   */
  async fork(threadId: string, turnId: string | null, title?: string): Promise<string> {
    const { id, mirror, socket } = this.need(threadId);
    const line = this.lines.get(id);
    let sourcePoint: Record<string, unknown> = { type: 'latest_stable' };
    if (turnId !== null) {
      if (!mirror) throw new Error('This conversation is not open');
      const ordinal = mirror.t3.ordinalOfTurn(turnId);
      if (ordinal === null) throw new Error('That turn is not there any more');
      const before = mirror.thread.turns.slice(0, mirror.thread.turns.findIndex((turn) => turn.id === turnId)).filter((turn) => turn.status !== 'running').at(-1);
      const run = before ? mirror.t3.runOfTurn(before.id) : null;
      if (!run) throw new Error('Nothing was said before that message to branch off from');
      sourcePoint = { type: 'run', runId: run };
    }
    const targetThreadId = randomUUID();
    const name = (title ?? `${line?.title ?? mirror?.thread.title ?? 'Thread'} (branch)`).trim().slice(0, 200) || 'Branch';
    await this.command(socket, { type: 'thread.fork', createdBy: 'user', creationSource: 'web', sourceThreadId: id, targetThreadId, sourcePoint, title: name });
    return mozelThreadId(targetThreadId);
  }

  /** The line of a thread as T3's list has it (the row's menu reads its states from it); null for one T3 does not list. */
  line(threadId: string): T3Line | null {
    const id = t3ThreadIdOf(threadId);
    return id ? (this.lines.get(id) ?? null) : null;
  }

  /** T3's archived threads of a project (its Archived list), newest first: each comes back with `unarchive`. */
  archivedOf(root: string): Array<{ threadId: string; title: string; at: number }> {
    return [...this.lines.values()]
      .filter((line) => line.archived && !line.deleted && (this.projects.get(line.projectId)?.root ?? line.worktreePath) === root)
      .map((line) => ({ threadId: line.threadId, title: line.title, at: line.updatedAt }))
      .sort((a, b) => b.at - a.at);
  }

  /** The user had the conversation before them: read in T3 too (its visit), as T3's own clients record it. */
  async seen(threadId: string): Promise<void> {
    const mirror = this.mirrors.get(threadId);
    if (mirror) this.apply(threadId, mirror, { type: 'seen' });
    const id = t3ThreadIdOf(threadId);
    if (!id || !this.socket?.open) return;
    await this.command(this.socket, { type: 'thread.visit', threadId: id, visitedAt: new Date().toISOString(), opened: true }).catch(() => undefined);
  }

  draft(threadId: string, text: string, which: 'draft' | 'stash' = 'draft'): void {
    const mirror = this.mirrors.get(threadId);
    if (mirror) mirror[which] = text;
  }

  /** A queued message (a run that waits its turn): changed, taken back, or sent into the run at work now. */
  async queued(threadId: string, turnId: string, change: { text: string | null } | 'steer'): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const run = mirror?.t3.queuedRuns().find((one) => mirror.t3.turnOf(String(one['id'])) === turnId);
    if (!run) throw new Error('That message is no longer waiting');
    const runId = String(run['id']);
    if (change === 'steer') {
      const active = mirror!.t3.activeRun();
      if (!active) await this.command(socket, { type: 'queued-run.start', threadId: id, runId });
      else await this.command(socket, { type: 'queued-message.promote-to-steer', threadId: id, queuedRunId: runId, targetRunId: active });
    } else if (change.text === null) await this.command(socket, { type: 'queued-run.cancel', threadId: id, runId });
    else await this.command(socket, { type: 'queued-run.edit', threadId: id, runId, text: change.text });
  }

  /** The files a turn changed, as T3's checkpoint names them, and the diff of one (T3's own, between its checkpoints). */
  turnFiles(threadId: string, turnId: string): Array<{ path: string; status: string }> {
    const mirror = this.mirrors.get(threadId);
    return (mirror?.t3.turnFiles(turnId) ?? []).map((file) => ({ path: file.path, status: file.kind === 'added' ? 'A' : file.kind === 'deleted' ? 'D' : 'M' }));
  }

  async turnDiff(threadId: string, turnId: string, file: string): Promise<string> {
    const { id, mirror, socket } = this.need(threadId);
    const ordinal = mirror?.t3.ordinalOfTurn(turnId) ?? null;
    if (ordinal === null || ordinal < 1) return '';
    // T3's patch of one run (between the checkpoints before and after it, counted in turns), the file's own part of it.
    const answer = (await socket.call('orchestration.getTurnDiff', { threadId: id, fromTurnCount: ordinal - 1, toTurnCount: ordinal }, 20_000).catch(() => null)) as Record<string, unknown> | null;
    return typeof answer?.['diff'] === 'string' ? fileSection(answer['diff'], file) : '';
  }

  // ----- what is not there ------------------------------------------------------------------------

  /**
   * Why nothing can be asked of T3 now, in words for the place that asked (null while connected). Every start of a
   * conversation goes through T3 (decision 0015): without it, the card, a schedule, a rule or a page question says this.
   */
  whyNot(): string | null {
    if (!this.enabled) return 'Conversations need T3 Code: turn it on in Settings › Agents';
    switch (this.stateNow.kind) {
      case 'connected':
        return null;
      case 'needs-pairing':
        return 'Mozel is not paired with T3 Code: pair it in Settings › Agents › T3 Code';
      case 'not-running':
        return 'T3 Code is not running: open it, and Mozel connects by itself';
      case 'connecting':
        return 'Connecting to T3 Code: try again in a moment';
      case 'protocol':
        return this.stateNow.said || 'This T3 Code speaks another protocol than Mozel';
      default:
        return this.stateNow.said ? `T3 Code: ${this.stateNow.said}` : 'T3 Code could not be reached';
    }
  }

  /** The scopes T3 granted, and the asked ones it did not (Settings › Agents › T3 Code says each; "Pair again" grants them). */
  granted(): string[] {
    return scopesOf(this.credential?.scope ?? '');
  }

  lacking(): string[] {
    return this.credential ? scopesLacking(this.granted()) : [];
  }

  private needScope(scope: string): void {
    if (!this.granted().includes(scope)) throw new Error(`T3 Code has not granted Mozel ${scope}: pair again in Settings › Agents to grant it`);
  }

  private open(): T3Socket {
    const why = this.whyNot();
    const socket = this.socket;
    if (why || !socket?.open) throw new Error(why ?? 'T3 Code is not connected: open T3 Code, and Mozel connects by itself');
    return socket;
  }

  /** One RPC of T3's, answered as an object (the stand-in and the server both answer objects or nothing). */
  private async rpc(method: string, payload: Record<string, unknown>, timeout = 20_000): Promise<Record<string, unknown>> {
    const answer = await this.open().call(method, payload, timeout);
    return answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  }

  // ----- a new thread -----------------------------------------------------------------------------

  /**
   * A new thread of T3's (decision 0015: the one way anything begins): in the project named, or the project of the
   * folder, or T3's "No project" for a quick chat or a page's question. Begun with the words given, on the agent chosen
   * (T3's defaults otherwise), in the workspace asked for (T3's own root or a worktree it makes). Returns Mozel's id;
   * the row comes when T3's list names it. The title is the first line of the words unless one is given; T3 names it
   * itself from the words only where `generateTitle` says so (its text-generation model: never for a test's thread).
   */
  async launch(options: T3LaunchOptions): Promise<string> {
    const socket = this.open();
    const projectId = options.projectId ?? (options.root !== undefined ? this.projectOfRoot(options.root)?.id : undefined) ?? (await this.ensureScratch());
    if (options.root !== undefined && options.projectId === undefined && !this.projectOfRoot(options.root)) throw new Error('T3 Code does not know this project: add it in T3 Code first');
    const project = this.projects.get(projectId) ?? null;
    const threadId = randomUUID();
    const defaults = (this.settings['defaultModelSelection'] ?? null) as Record<string, unknown> | null;
    const projectDefault = project?.defaultModel ?? null;
    const ready = this.providers.map((one) => one as Record<string, unknown>).find((one) => one['enabled'] === true && one['status'] === 'ready');
    const instanceId = options.instanceId ?? strOf(projectDefault?.['instanceId'], strOf(defaults?.['instanceId'], strOf(ready?.['instanceId'], 'claudeAgent')));
    const provider = this.provider(instanceId);
    const models = Array.isArray(provider?.['models']) ? (provider['models'] as Array<Record<string, unknown>>) : [];
    // A model Mozel names is taken where the provider offers it (by its id, one of its other names, or a word of its id: `haiku`).
    const named = pickModel(models.map((one) => ({ id: strOf(one['slug']), aliases: Array.isArray(one['aliases']) ? (one['aliases'] as unknown[]).map(String) : [] })), options.model ?? null);
    const own = projectDefault && projectDefault['instanceId'] === instanceId && typeof projectDefault['model'] === 'string' ? projectDefault['model'] : defaults && defaults['instanceId'] === instanceId && typeof defaults['model'] === 'string' ? defaults['model'] : null;
    const model = named ?? own ?? strOf(models.find((one) => one['isDefault'] === true)?.['slug'], strOf(models[0]?.['slug'], 'default'));
    // An effort asked for goes as the provider's own option for this model, where it has one (none: the model's own effort).
    const effortId = options.effort ? this.effortIdOf(instanceId, model) : null;
    const modelOptions = effortId && options.effort ? [{ id: effortId, value: options.effort }] : [];
    const messageId = randomUUID();
    const attachments = await this.upload(socket, threadId, messageId, options.images ?? []);
    const runtimeMode = options.access ? MODE_OF_ACCESS[options.access] : strOf(this.settings['defaultRuntimeMode'], 'full-access');
    const title = (options.title ?? options.text).trim().split('\n')[0]!.slice(0, 80) || 'New thread';
    // No words yet (a page's own conversation opens before its first question): the thread stands idle until a message comes.
    const begun = options.text.trim() !== '' || attachments.length > 0;
    const workspace = options.workspace ?? { type: 'root' };
    await socket.call('orchestration.launchThread', {
      commandId: randomUUID(),
      creationSource: options.creationSource ?? 'web',
      threadId,
      projectId,
      title,
      generateTitle: options.generateTitle ?? (options.title === undefined),
      modelSelection: { instanceId, model, options: modelOptions },
      runtimeMode,
      interactionMode: options.plan ? 'plan' : 'default',
      workspaceStrategy: workspace.type === 'worktree' ? { type: 'worktree', baseRef: workspace.baseRef || 'HEAD', ...(workspace.branch ? { branch: workspace.branch } : {}) } : workspace.type === 'existing_worktree' ? { type: 'existing_worktree', worktreePath: workspace.worktreePath } : { type: 'root', ...(workspace.branch ? { branch: workspace.branch } : {}) },
      ...(begun ? { initialMessage: { messageId, text: options.text, attachments, ...(options.context ? { context: options.context } : {}) } } : {}),
    });
    const made = mozelThreadId(threadId);
    if (options.tags?.includes(QUICK_CHAT_TAG)) this.quickBegun.add(made);
    for (const tag of options.tags ?? []) await this.tag(made, tag, true).catch((error: unknown) => console.warn('[t3] a tag could not be set:', error instanceof Error ? error.message : error));
    return made;
  }

  /**
   * T3's "No project" (`projects.ensureScratch`): the project a quick chat or a page's question lives in; made by T3 on
   * the first ask, under its own home. Unavailable when T3's home sits inside a Git repository: T3 says so, and so does the caller.
   */
  async ensureScratch(): Promise<string> {
    if (this.scratchId && this.projects.has(this.scratchId)) return this.scratchId;
    const answer = await this.rpc('projects.ensureScratch', {});
    const id = strOf(answer['projectId']);
    if (id === '') throw new Error('T3 Code gave no “No project” for threads without a project');
    this.scratchId = id;
    return id;
  }

  /** Whether a thread stands in T3's "No project" (a quick chat or a page's question). */
  isScratch(threadId: string): boolean {
    const line = this.line(threadId);
    return line !== null && this.scratchId !== null && line.projectId === this.scratchId;
  }

  /** T3's Make it a project: the thread is re-homed into a project of its own under T3's `projects/` folder; its id comes back. */
  async createFromThread(threadId: string): Promise<string> {
    const { id } = this.need(threadId);
    const answer = await this.rpc('projects.createFromThread', { threadId: id });
    return strOf(answer['projectId']);
  }

  /**
   * A session Claude Code or Codex kept on this Mac, taken in as T3's own Import takes it (its welcome page: the scan, the
   * project made where T3 has none, `agentSessions.import` of that project; apps/web/src/components/onboarding/
   * WelcomePage.tsx). T3 reads the files itself and takes in the project's recent sessions together, each a thread that
   * goes on in the same session (`import:<instance>:<session id>`, settled); the one asked for is brought back to the
   * list (unsettled, unarchived) and its id in Mozel comes back. Mozel sends no word of the session.
   */
  async importSession(session: HostSessionImport): Promise<HostSessionImported> {
    this.open();
    const scan = await this.rpc('agentSessions.scan', {}, 120_000);
    const candidates = (Array.isArray(scan['candidates']) ? (scan['candidates'] as unknown[]) : []).map((one) => (one && typeof one === 'object' ? (one as Record<string, unknown>) : {}));
    const { root, projectId: scanned } = importRootOf(candidates.map((one) => ({ path: strOf(one['path']), projectId: strOf(one['projectId']) || null })), session.roots);
    if (root === '') throw new Error('That session names no folder');
    const all = [...this.projects.values()];
    const archived = all.find((project) => project.root === root && project.archived);
    let projectId = (scanned && this.projects.has(scanned) && !this.projects.get(scanned)!.archived ? scanned : null) ?? this.projectOfRoot(root)?.id ?? null;
    if (projectId === null && archived) throw new Error(`T3 Code keeps ${path.basename(root)} archived: bring the project back in T3 Code first`);
    if (projectId === null) {
      // A project of T3's for the folder, as T3's own Import makes one (its folder must be there).
      const made = await this.rpc('projects.mutate', { type: 'project.create', commandId: randomUUID(), projectId: randomUUID(), title: path.basename(root) || root, workspaceRoot: root, createWorkspaceRootIfMissing: false, defaultModelSelection: null });
      projectId = strOf(made['id']);
      if (projectId === '') throw new Error('T3 Code made no project for the folder');
    }
    const answer = await this.rpc('agentSessions.import', { projectId, expectedWorkspaceRoot: root }, 180_000);
    const brought = typeof answer['importedCount'] === 'number' ? answer['importedCount'] : 0;
    const skipped = typeof answer['skippedCount'] === 'number' ? answer['skippedCount'] : 0;
    // The thread comes on T3's list a moment later.
    let id: string | null = null;
    for (let tries = 0; tries < 50 && id === null; tries += 1) {
      id = importedThreadOf(this.lines.keys(), session.sessionId);
      if (id === null) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (id === null) throw new Error(notTakenWords(session.at, skipped));
    const line = this.lines.get(id)!;
    const threadId = mozelThreadId(id);
    if (line.deleted) throw new Error('T3 Code took this session in before, and its thread was deleted there');
    if (line.archived) await this.unarchive(threadId);
    if (line.settled !== null) await this.settle(threadId, false);
    return { threadId, brought };
  }

  // ----- more of a thread -------------------------------------------------------------------------

  /** T3's tag (a free string of 64 characters at most, no colour), set or taken off. */
  async tag(threadId: string, tag: string, tagged: boolean): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.tag.set', threadId: id, tag: tag.trim().slice(0, 64), tagged });
  }

  /** T3's own rollback to the checkpoint a turn left (its files too where asked): Mozel's Take back. */
  async rollback(threadId: string, turnId: string, restoreFiles: boolean): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const checkpoint = mirror?.t3.checkpointOf(turnId) ?? null;
    if (!checkpoint) throw new Error('T3 Code kept no checkpoint of that turn');
    await this.command(socket, { type: 'checkpoint.rollback', threadId: id, scopeId: checkpoint.scopeId, checkpointId: checkpoint.checkpointId, restoreFiles });
  }

  /** T3's merge-back of a branch (a fork or a child) into the thread it came from, from its latest stable point. */
  async mergeBack(sourceThreadId: string, targetThreadId: string): Promise<void> {
    const source = this.need(sourceThreadId);
    const target = this.need(targetThreadId);
    await this.command(source.socket, { type: 'thread.merge_back', createdBy: 'user', creationSource: 'web', sourceThreadId: source.id, targetThreadId: target.id, sourcePoint: { type: 'latest_stable' } });
  }

  /** An issue of one of T3's trackers linked to the thread (T3's clients show the badge). */
  async linkIssue(threadId: string, issue: { tracker: string; host: string; scope: string; key: string; url: string; displayKey: string; title: string; source?: 'manual' | 'agent' }): Promise<void> {
    const { id, socket } = this.need(threadId);
    const line = this.lines.get(id);
    await this.command(socket, { type: 'thread.issue.link', threadId: id, tracker: issue.tracker, host: issue.host, scope: issue.scope, key: issue.key, projectId: line?.projectId ?? '', url: issue.url, displayKey: issue.displayKey, title: issue.title, source: issue.source ?? 'manual' });
  }

  /** A pull request made elsewhere linked to the thread (T3 then watches it). */
  async linkPullRequest(threadId: string, pull: { host: string; repository: string; number: number; url: string; source?: 'manual' | 'created' | 'agent' }): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.pull-request.link', threadId: id, host: pull.host, repository: pull.repository, number: pull.number, url: pull.url, source: pull.source ?? 'manual' });
  }

  /**
   * A message into a thread from another thread's agent (team talk, decision 0015 B8): T3 shows it to the agent as sent
   * by the agent in that thread, not the user. Queued after a run at work.
   */
  async dispatchFrom(senderThreadId: string, threadId: string, text: string): Promise<void> {
    const sender = this.need(senderThreadId);
    const { id, mirror, socket } = this.need(threadId);
    const active = mirror?.t3.activeRun() ?? null;
    await this.command(socket, { type: 'message.dispatch', createdBy: 'agent', creationSource: 'web', threadId: id, messageId: randomUUID(), text, attachments: [], senderThreadId: sender.id, ...(active ? { dispatchMode: { type: 'queue_after_active' } } : { deliveryIntent: 'auto', dispatchMode: { type: 'start_immediately' } }) });
  }

  /** The thread's family as T3 knows it: the root, its forks and their subagent trees (a lead with its children). */
  async family(threadId: string): Promise<T3Line[]> {
    const { id } = this.need(threadId);
    const answer = await this.rpc('orchestration.getThreadFamily', { threadId: id });
    return (Array.isArray(answer['threads']) ? (answer['threads'] as unknown[]) : []).map((raw) => lineOf(raw, 'active')).filter((line): line is T3Line => line !== null);
  }

  /** T3's search in what was said (titles, branches, messages), in the projects named or all: each hit with its line. */
  async search(query: string, projectIds?: string[]): Promise<Array<{ threadId: string; projectId: string; snippet: string; source: string; line: T3Line | null }>> {
    const words = query.trim().slice(0, 200);
    if (words.length < 2) return [];
    const answer = await this.rpc('orchestration.searchThreads', { query: words, limit: 20, ...(projectIds && projectIds.length > 0 ? { projectIds } : {}) }, 15_000);
    const found = new Map<string, T3Line>();
    for (const raw of Array.isArray(answer['threads']) ? (answer['threads'] as unknown[]) : []) {
      const line = lineOf(raw, 'active');
      if (line) found.set(line.id, line);
    }
    return (Array.isArray(answer['matches']) ? (answer['matches'] as Array<Record<string, unknown>>) : []).map((match) => {
      const id = strOf(match['threadId']);
      return { threadId: mozelThreadId(id), projectId: strOf(match['projectId']), snippet: strOf(match['snippet']), source: strOf(match['source'], 'user'), line: found.get(id) ?? this.lines.get(id) ?? null };
    });
  }

  /** The whole thread's diff as T3 computes it between its first and last checkpoint. */
  async fullDiff(threadId: string): Promise<string> {
    const { id, mirror } = this.need(threadId);
    const turns = mirror?.thread.turns.length ?? 0;
    const answer = await this.rpc('orchestration.getFullThreadDiff', { threadId: id, ...(turns > 0 ? { toTurnCount: turns } : {}) });
    return strOf(answer['diff']);
  }

  /** A thread's transcript (its items), read once over HTTP without following it: for a settled line of the Score. */
  async transcript(threadId: string): Promise<unknown[]> {
    const id = t3ThreadIdOf(threadId);
    if (!id) throw new Error('Not a thread of T3 Code');
    const body = (await this.httpGet(`/api/orchestration/threads/${encodeURIComponent(id)}/transcript`)) as Record<string, unknown> | null;
    return Array.isArray(body?.['items']) ? (body['items'] as unknown[]) : [];
  }

  // ----- T3's lists and actions beyond a thread --------------------------------------------------

  /** T3's scheduled tasks as its stream last said them, and the server's time zone for fixed times. */
  scheduledTasks(): { tasks: unknown[]; timeZone: string | null } {
    return this.scheduled;
  }

  /** A scheduled task made or changed in T3 (its Scheduled tasks page shows it at once). */
  async upsertScheduledTask(input: Record<string, unknown>): Promise<string> {
    const answer = await this.rpc('scheduledTasks.upsert', { commandId: randomUUID(), createdBy: 'user', creationSource: 'web', ...input });
    const task = (answer['task'] ?? answer) as Record<string, unknown>;
    return strOf(task['id']);
  }

  async setScheduledTaskEnabled(id: string, enabled: boolean): Promise<void> {
    await this.rpc('scheduledTasks.setEnabled', { id, enabled });
  }

  async runScheduledTaskNow(id: string): Promise<void> {
    await this.rpc('scheduledTasks.runNow', { id });
  }

  async deleteScheduledTask(id: string): Promise<void> {
    await this.rpc('scheduledTasks.delete', { id });
  }

  /** The issues of T3's trackers (GitHub, GitLab, Azure DevOps, Forgejo, TanStack Source, Linear), as T3 lists them. */
  async issues(input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.rpc('issues.list', { state: 'open', ...input }, 30_000);
  }

  async issueCandidates(scope: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('issues.candidates', scope, 30_000);
  }

  async issueComments(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('issues.comments', input, 30_000);
  }

  /** An issue closed or reopened through T3 (`source-control:write`). */
  async setIssueState(input: Record<string, unknown>): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('issues.setState', input, 30_000);
  }

  async commentIssue(input: Record<string, unknown>): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('issues.comment', input, 30_000);
  }

  /** The pull requests T3 lists for a project, and what it knows of one. */
  async pulls(input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.list', { state: 'open', ...input }, 30_000);
  }

  async pullChecks(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.checks', input, 30_000);
  }

  async pullDetail(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.detail', input, 30_000);
  }

  async pullThreadComments(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.threadComments', input, 30_000);
  }

  /** Ready, land, close, and the rest of T3's actions on a pull request (`source-control:write`). */
  async pullAction(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.needScope('source-control:write');
    return this.rpc('pullRequests.runAction', input, 60_000);
  }

  async pullReply(input: Record<string, unknown>): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('pullRequests.replyToThread', input, 30_000);
  }

  async pullResolve(input: Record<string, unknown>): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('pullRequests.setThreadResolution', input, 30_000);
  }

  async pullReviewGuide(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.generateReviewGuide', input, 120_000);
  }

  /**
   * The plans' limits of every enabled provider, as T3 last said them (`usageLimits` on its providers, kept fresh by its
   * config stream), for the dashboard's Plan usage. Empty while the socket to T3 is closed: what it said before is
   * not shown as if it were now. (The socket, not the link's state: the config's snapshot, which tells the dashboard to
   * read again, comes before the link calls itself connected.)
   */
  planUsage(now = Date.now()): AgentUsage[] {
    if (!this.socket?.open) return [];
    return planOfT3(this.providers, now);
  }

  /**
   * The tokens of the last `days` days, by hour and model, as T3 counts them from the agents' own records (its Usage page's
   * read, `server.getUsageSummary`, `diagnostics:read`), for the dashboard's token widgets. T3's summary names no
   * project. It reads the agents' transcripts of the whole machine: the providers it read are `covers`.
   */
  async tokenUsage(days: number, now = Date.now()): Promise<HostTokens> {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const summary = await this.usage(usageAsk(days, now, timeZone));
    return { records: usageRecordsOfT3(summary), covers: coversOfT3(summary), what: 'usage summary' };
  }

  /** The plans' usage as T3 reads it from the agents' own records (`diagnostics:read`). */
  async usage(input: { sinceDay: string; untilDay: string; timeZone: string; resolution?: string }): Promise<Record<string, unknown>> {
    this.needScope('diagnostics:read');
    return this.rpc('server.getUsageSummary', { ...input, provisional: true }, 60_000);
  }

  /** The branches of a checkout, as T3 lists them for its composer's worktree choice. */
  async listRefs(cwd: string, query?: string): Promise<Array<{ name: string; kind: string }>> {
    const answer = await this.rpc('vcs.listRefs', { cwd, ...(query ? { query } : {}), limit: 100 });
    return (Array.isArray(answer['refs']) ? (answer['refs'] as Array<Record<string, unknown>>) : []).map((ref) => ({ name: strOf(ref['name']), kind: strOf(ref['kind'], 'local') })).filter((ref) => ref.name !== '');
  }

  /** A worktree T3 made, removed by T3 on the user's press (`source-control:write`). */
  async removeWorktree(cwd: string, worktree: string): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('vcs.removeWorktree', { cwd, path: worktree }, 60_000);
  }

  /** T3's git button: commit, push, a pull request, on the thread's checkout, so that T3's thread shows its PR (`source-control:write`). */
  async stackedAction(input: { cwd: string; action: 'commit' | 'push' | 'create_pr' | 'commit_push' | 'commit_push_pr'; commitMessage?: string; filePaths?: readonly string[]; threadId?: string }): Promise<Record<string, unknown>> {
    this.needScope('source-control:write');
    const threadId = input.threadId ? (t3ThreadIdOf(input.threadId) ?? undefined) : undefined;
    const line = threadId ? this.lines.get(threadId) : undefined;
    return this.rpc('git.runStackedAction', { actionId: randomUUID(), cwd: input.cwd, action: input.action, ...(input.commitMessage ? { commitMessage: input.commitMessage } : {}), ...(input.filePaths && input.filePaths.length > 0 ? { filePaths: [...input.filePaths] } : {}), ...(threadId ? { threadId } : {}), ...(line ? { projectId: line.projectId } : {}) }, 300_000);
  }

  // ----- a thread's branch, as T3 watches it (docs/decisions/0015-engine-to-t3.md B2, B3; main/t3/branch.ts) -----

  /** A project T3 lists, by its id (archived ones too: a thread's row may still name one). */
  project(projectId: string): T3Project | null {
    return this.projects.get(projectId) ?? null;
  }

  /**
   * T3's git status of a checkout, as its own clients follow it (`subscribeVcsStatus`: a snapshot, then the local half or the
   * remote half as each changes; `orchestration:read`). Each event goes to `onEvent` as it came (shared/t3-pull.ts folds
   * them); `ended` settles when the stream ends (the socket closed, T3 refused, `stop`).
   */
  vcsStatus(cwd: string, onEvent: (event: unknown) => void): { stop: () => void; ended: Promise<{ ok: boolean; error: string | null }> } {
    const socket = this.socket;
    if (!socket?.open) return { stop: () => undefined, ended: Promise.resolve({ ok: false, error: this.whyNot() ?? 'T3 Code is not connected' }) };
    const stream = socket.stream('subscribeVcsStatus', { cwd, includeRemote: true }, (values) => {
      for (const value of values) onEvent(value);
    });
    return { stop: stream.stop, ended: stream.ended.then((exit) => ({ ok: exit.ok, error: exit.ok ? null : exit.error })) };
  }

  /** A pull request's conversation as T3 reads it from the host: its comments, reviews and review threads on lines. */
  async pullActivity(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.activity', input, 30_000);
  }

  /** A review submitted on the host through T3 (approve, request changes, a comment; `source-control:write`). */
  async pullReview(input: Record<string, unknown>): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('pullRequests.submitReview', input, 60_000);
  }

  /** A pull request's title or body changed on the host through T3 (`source-control:write`). */
  async pullUpdate(input: Record<string, unknown>): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('pullRequests.update', input, 60_000);
  }

  /** Stops following everything (Mozel quits). */
  shutdown(): void {
    this.enabled = false;
    this.disconnect();
  }

  /** Whether a run of any thread is at work (the Mac is kept awake for agents at work). */
  working(): boolean {
    return [...this.lines.values()].some((line) => line.activity !== null && !ENDED.has(line.activity));
  }
}

class ProtocolRefused extends Error {}

/** One file's part of a patch as Git prints it (from its `diff --git` line up to the next file's), or '' when absent. */
export function fileSection(patch: string, file: string): string {
  const parts = patch.split(/^(?=diff --git )/m);
  const wanted = file.replace(/^\.\//, '');
  return parts.find((part) => part.startsWith('diff --git ') && (part.split('\n', 1)[0]!.endsWith(` b/${wanted}`) || part.split('\n', 1)[0]!.includes(` a/${wanted} `))) ?? '';
}

/** A string T3 sent, or what stands in for it. */
function strOf(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/** The kinds of picture a message may carry (contracts' PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES), and the most read. */
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const PICTURE_MAX_BYTES = 12 * 1024 * 1024;

/** A served picture as the page draws one: its type from the answer's header, its bytes in base64. */
async function pictureOf(answer: Awaited<ReturnType<Fetch>>): Promise<{ mediaType: string; data: string } | null> {
  const mediaType = (answer.headers?.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!PICTURE_TYPES.has(mediaType) || !answer.arrayBuffer) return null;
  const bytes = Buffer.from(await answer.arrayBuffer());
  return bytes.length > 0 && bytes.length <= PICTURE_MAX_BYTES ? { mediaType, data: bytes.toString('base64') } : null;
}
