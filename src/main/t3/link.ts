// The link to T3 Code: Mozel as one more client of the user's own T3 server, on this machine only. It finds the server
// (its record in T3's home), opens one socket with Mozel's credential (main/t3/auth.ts), keeps T3's list of projects and
// threads, follows the threads Mozel draws and the teams at work (history, then each change), and carries out what the
// user presses in Mozel's conversation: a message, a stop, an answer, a mode, a model. Every write is a command of T3's
// own protocol, sent only on a user press. T3 holds the conversation, so what is said in either app shows in both. T3's
// settings are never changed.
//
// It knows nothing of windows: everything goes out through the injected functions.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants as fsConstants } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { newThread, reduceThread, reduceThreadAll, summaryOf, threadInParts, type AgentAccess, type AgentAnswer, type AgentCapabilities, type AgentCatalog, type AgentEvent, type AgentModel, type AgentProviderChoices, type AgentSkill, type AgentThread, type ThreadSummary, PICTURE_TYPES } from '../../shared/agent.ts';
import type { Task } from '../../shared/tasks.ts';
import { driverOfInstance, isScratchProject, lineOf, projectOf, summaryOfLine, taskOfLine, type T3Line, type T3Project } from '../../shared/t3-shell.ts';
import { effortOf, EFFORT_OPTIONS, MODE_OF_ACCESS, T3_ATTACHMENT_ID, T3Thread } from '../../shared/t3-thread.ts';
import { mozelThreadId, PAIRING_CODE, readPairingPaste, readRuntime, scopesOf, shortId, T3_PRESET, T3_PROTOCOL, T3_SCOPE_LIST, t3ThreadIdOf, type T3Runtime, LOOPBACK } from '../../shared/t3-wire.ts';
import { dpopProof, pair, renew, socketAddress, T3AuthError, type CredentialStore, type Fetch, type T3Credential } from './auth.ts';
import { T3CallError, T3Socket, type SocketMaker } from './client.ts';
import { cardFailureWords, secretAnswer } from '../../shared/t3-cards.ts';
import { heldStatus, limitsOfT3, runUnderWay, type HostLimits, type AgentHost, type AgentHostCapabilities, type AgentHostState, type AgentHostStateKind, type HostLaunchOptions, type HostModelCatalog, type HostSessionImport, type HostSessionImported, type HostScope, type PairingWords } from '../../shared/agent-hosts.ts';
import { pickModel } from '../../shared/mozel-ai.ts';
import { isQuickChat, quickChatAllows, QUICK_CHAT_TAG } from '../../shared/quick-chat.ts';
import { importedThreadOf, importRootOf, notTakenWords } from '../session-import.ts';
import { toLetGo } from '../host-kit/followed.ts';
import { HostDrafts } from '../host-drafts.ts';
import type { AttentionWhy } from '../../shared/notify-words.ts';

type T3StateKind = AgentHostStateKind;

/** The link's state for Settings › Agents, in the shape shared by every host (shared/agent-hosts.ts). */
export type T3StateView = AgentHostState;

interface T3LinkDeps {
  /** T3's home folder (`~/.t3`; a temporary one in tests). */
  home: () => string;
  credentials: CredentialStore;
  fetch: Fetch;
  socket: SocketMaker;
  /** The client name Mozel gives T3 (shown in T3's Authorized clients list). */
  label: string;
  version: string;
  stateChanged: (state: T3StateView) => void;
  /** T3's projects or threads changed (rows, marks, names). */
  listChanged: () => void;
  /** One event of a thread shown in Mozel, numbered in order (`agent:event`). */
  event: (threadId: string, seq: number, event: AgentEvent) => void;
  /** Something to notify the user of while they look elsewhere (a request, a finished or failed run). */
  attention?: (threadId: string, title: string, why: AttentionWhy) => void;
  /** Feeds the side store (main/t3/side.ts): a line changed, a thread deleted, a project removed, a fresh snapshot. */
  heard?: (line: T3Line, before: T3Line | null) => void;
  removed?: (threadId: string, title: string) => void;
  projectRemoved?: (projectId: string) => void;
  snapshot?: (lines: T3Line[]) => void;
  /** Whether a conversation is on screen now, in any window: it is not let go of. */
  shown?: (threadId: string) => boolean;
  /** Whether a conversation stands in Mozel's own list: of what does not, nothing is followed. */
  here?: (threadId: string) => boolean;
  /** What stands in the fields, not sent yet; in memory alone without it. */
  drafts?: HostDrafts;
  /** Delay between retries while T3 is unreachable (shorter in tests). */
  retryMs?: number;
  /** How long the list, the providers and T3's word that they are complete are awaited together (shorter in tests). */
  listMs?: number;
  /** The names and addresses of this Mac (a pairing link may name one when T3 shares itself on the network). */
  thisMac?: () => ReadonlySet<string>;
}

/**
 * The names and addresses of this Mac: loopback, every local interface address, and the host name. A T3 pairing link
 * naming one of them points at the T3 on this Mac (T3 puts its network address in the link when shared on the
 * network). Its code is always exchanged at the loopback address from T3's own record.
 */
function thisMacNames(): Set<string> {
  const names = new Set(LOOPBACK);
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

/** Parses the one-time code from `t3 auth pairing create --json` output, or null. */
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

/** Options for a new T3 thread (`launch`, which every start goes through), in the shape shared by every host. */
type T3LaunchOptions = HostLaunchOptions;

/** A T3 thread's id and its records. */
interface Holder {
  id: string;
  t3: T3Thread;
}

interface Mirror {
  t3: T3Thread;
  thread: AgentThread;
  seq: number;
  stop: (() => void) | null;
  /** The snapshot arrived. Until then the page shows what the shell knows. */
  loaded: boolean;
  /** Older history is being read (a bounded window). */
  paging: boolean;
  /** While the thread is put together again a piece at a time: what waits until it is whole. Null otherwise. */
  later: Array<() => void> | null;
  /** Where the older history begins, while it was not read: it is, once the thread is shown (`view`). */
  older: string | null;
  /** A page shows it or did, not only the sidebar's state of its team. */
  shown: boolean;
  /** Its last run's outputs are being read (`fillOutputs`), and those T3 did not give. */
  filling: boolean;
  missed: Set<string>;
  stash: string;
  /**
   * A model of another provider picked in Mozel, held for the next message. T3's own composer keeps such a pick in its
   * draft and sends it with the message (`message.dispatch`'s `modelSelection`), never alone, because switching instance
   * replaces the live session, which may hold an open question (`useApplyThreadModelPick`).
   */
  next: { instanceId: string; model: string; options: Array<{ id: string; value: unknown }> } | null;
  viewedAt: number;
  /**
   * What a branch began with (its parent's history up to the fork's run), read once and shown before its own, as T3's
   * client does; and the threads that hold it.
   */
  inherited: { turns: AgentThread['turns']; entries: AgentThread['entries']; sources: Holder[] } | null;
  inheriting: boolean;
  /** What T3 still waits on after the run ended, as Mozel last showed it (`heldStatus`), or null. */
  held?: string | null;
}

/** Most threads at rest followed at once, the last shown (`trim`). */
const FOLLOWED_MAX = 8;
/** Most pages of older history read into a long thread (T3 sends ten user turns per page). */
const HISTORY_PAGES_MAX = 20;
/** How long a thread is put together at a stretch, before main does what else waits. */
const PIECE_MS = 6;
/** Most branches of branches followed back to where a conversation began. */
const FORKS_MAX = 8;
/** T3's longest accepted prompt (`PROVIDER_SEND_TURN_MAX_PROMPT_CHARS`), enforced in Mozel's field first. */
const PROMPT_MAX = 120_000;
const refuseLong = (text: string): void => {
  const over = text.length - PROMPT_MAX;
  if (over > 0) throw new Error(`Prompt is ${over.toLocaleString('en-US')} ${over === 1 ? 'character' : 'characters'} over the ${PROMPT_MAX.toLocaleString('en-US')}-character limit. Shorten or split it before sending.`);
};

export class T3Link implements AgentHost {
  readonly id = 't3' as const;
  readonly name = 'T3 Code';
  private readonly deps: T3LinkDeps;
  private readonly drafts: HostDrafts;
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
  /** The lines whose thread T3 was told a visit of. */
  private readonly visited = new WeakSet<object>();
  private shellSequence = 0;
  private shellStop: (() => void) | null = null;
  private readonly mirrors = new Map<string, Mirror>();
  private providers: unknown[] = [];
  private settings: Record<string, unknown> = {};
  /** T3's "No project" (`projects.ensureScratch`), once requested on this connection. */
  private scratchId: string | null = null;
  private environmentId: string | null = null;
  /** The server's own `capabilities` from its descriptor (not the host verbs of `capabilities()`). */
  private serverCapabilities: Record<string, unknown> = {};
  /** The shell stream's position: a resubscription resumes from the last sequence (or takes a new snapshot). */
  private generation = 0;
  /** Quick chats started from Mozel in this run (T3 reports their tag a moment later in the shell). */
  private readonly quickBegun = new Set<string>();
  /** Requests Mozel answered itself (a quick chat's web search or fetch), by thread and request, each once. */
  private readonly allowedHere = new Set<string>();

  constructor(deps: T3LinkDeps) {
    this.deps = deps;
    this.drafts = deps.drafts ?? new HostDrafts();
  }

  // ----- the host (shared/agent-hosts.ts) ----------------------------------------------------------

  capabilities(): AgentHostCapabilities {
    return { pairing: 'link', scopes: true, worktree: true, markUnread: true, openApp: true };
  }

  scopesAsked(): HostScope[] {
    return [...T3_SCOPE_LIST];
  }

  pairingWords(): PairingWords {
    return {
      hint: 'The code or the link works, whichever you copied. Mozel uses it once and keeps a key of its own, sealed in the Keychain; it talks to T3 Code on this Mac only.',
      placeholder: 'Paste the code or the link',
      // T3 Code 0.1.11's own wording (`ConnectionsSettings.tsx`, `AuthorizedClientsSettings.tsx`).
      steps: ['In T3 Code, open Settings › Sharing & access.', 'Under Authorized clients, press Create link, then Create link again in the box that opens.', 'Press Copy code (behind Share, it is Copy code only), then paste it here.'],
      quick: this.pairingCommand() ? 'Mozel asks T3 Code’s own t3 command for a one-time code and uses it at once: nothing to copy. T3 Code must be running.' : null,
    };
  }

  /**
   * T3's own CLI as T3 Code installs it in its home (`<home>/bin/t3`, which runs the desktop app's bundled CLI), or null
   * when missing or not executable. Never a program found on PATH.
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

  /** Opens T3 Code's desktop app by its bundle id, for the agents' own settings. False when not installed. */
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

  /** Turns the link on or off (Settings › Agents). Off, nothing is asked of T3 and none of its threads are shown. */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) {
      this.disconnect();
      this.projects.clear();
      this.lines.clear();
      // The lists were dropped, so the next subscription must be fresh: a resumed one brings only events, and the rows
      // would stay missing until Mozel restarted.
      this.shellSequence = 0;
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

  /** Retries now (the Mac woke, the user pressed Try Again, T3 was opened). */
  wake(): void {
    if (!this.enabled) return;
    if (this.socket?.open) {
      // A socket that survived sleep may be dead without knowing: probe it once and close it if it does not answer.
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
    this.scratchId = null;
    const socket = this.socket;
    this.socket = null;
    this.generation += 1;
    // A connect under way began with what is no longer so, and ends by itself: the next one does not wait for it.
    this.connecting = null;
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
    if (this.connecting) return this.connecting;
    const connecting = this.connectOnce().finally(() => {
      if (this.connecting === connecting) this.connecting = null;
    });
    this.connecting = connecting;
    return connecting;
  }

  private async connectOnce(): Promise<void> {
    if (!this.enabled || this.socket?.open) return;
    // Turned off, forgotten or paired anew during a wait below (`disconnect` moves the generation on): this connect stops
    // there, or it would open a socket and say "connected" while off, or keep a credential that was forgotten.
    const begun = this.generation;
    const overtaken = (): boolean => !this.enabled || begun !== this.generation;
    const runtime = await this.readRuntime();
    if (overtaken()) return;
    if (!runtime) {
      this.runtime = null;
      this.setState('not-running', 'T3 Code is not running');
      return this.retry();
    }
    this.runtime = runtime;
    // The server states its identity and protocol before anything is sent with a token.
    let descriptor: Record<string, unknown>;
    try {
      const answer = await this.deps.fetch(`${runtime.origin}/.well-known/t3/environment`, { method: 'GET', headers: { accept: 'application/json' } });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      descriptor = (await answer.json()) as Record<string, unknown>;
    } catch {
      if (overtaken()) return;
      this.setState('not-running', 'T3 Code is not running');
      return this.retry();
    }
    if (overtaken()) return;
    const protocol = Number(descriptor['orchestrationProtocolVersion']);
    this.stateNow = { ...this.stateNow, version: typeof descriptor['serverVersion'] === 'string' ? descriptor['serverVersion'] : null, label: typeof descriptor['label'] === 'string' ? descriptor['label'] : null };
    if (protocol !== T3_PROTOCOL) {
      this.setState('protocol', `This T3 Code speaks protocol ${Number.isFinite(protocol) ? protocol : 'unknown'}; Mozel speaks ${T3_PROTOCOL}. Use T3 Code itself until Mozel is updated`);
      return;
    }
    this.environmentId = typeof descriptor['environmentId'] === 'string' ? descriptor['environmentId'] : null;
    this.serverCapabilities = descriptor['capabilities'] && typeof descriptor['capabilities'] === 'object' ? (descriptor['capabilities'] as Record<string, unknown>) : {};
    let credential = this.credential ?? (await this.deps.credentials.read());
    if (overtaken()) return;
    if (credential?.environmentId && this.environmentId && credential.environmentId !== this.environmentId) credential = null;
    if (!credential) {
      this.setState('needs-pairing');
      return;
    }
    // The server may have moved to another port since pairing: the credential follows the server, not the port.
    credential = { ...credential, origin: runtime.origin };
    this.setState('connecting');
    /** The generation this connect opened its socket in, once it has. */
    let ours: number | null = null;
    try {
      if (credential.kind === 'dpop' && credential.expiresAt < Date.now() + 60_000) {
        credential = await renew(this.deps.fetch, credential);
        if (overtaken()) return;
        await this.keep(credential);
        if (overtaken()) return;
      }
      this.credential = credential;
      const address = await socketAddress(this.deps.fetch, credential, runtime.origin.replace(/^http/, 'ws'), T3_PROTOCOL, { surface: 'mozel', version: this.deps.version }).catch(async (error: unknown) => {
        // An expired token renews once and retries. A refused one needs a new pairing.
        if (error instanceof T3AuthError && error.status === 401 && credential?.kind === 'dpop' && !overtaken()) {
          credential = await renew(this.deps.fetch, credential);
          if (overtaken()) throw error;
          await this.keep(credential);
          this.credential = credential;
          return socketAddress(this.deps.fetch, credential, runtime.origin.replace(/^http/, 'ws'), T3_PROTOCOL, { surface: 'mozel', version: this.deps.version });
        }
        throw error;
      });
      if (overtaken()) return;
      const generation = (this.generation += 1);
      ours = generation;
      const socket = new T3Socket(address, this.deps.socket, (why) => this.lost(generation, why));
      this.socket = socket;
      await socket.opened().catch(async (error: unknown) => {
        // The upgrade was refused. 426 is the protocol version gate; an HTTP probe tells which it was.
        const probe = await this.deps.fetch(`${runtime.origin}/ws?orchestrationProtocol=${T3_PROTOCOL}`, { method: 'GET', headers: {} }).catch(() => null);
        if (probe?.status === 426) throw new ProtocolRefused();
        throw error;
      });
      this.retryDelay = 0;
      // The line went while the list was awaited (`lost` said so), or the link was turned off.
      if (!(await this.follow(socket, generation))) return;
      this.setState('connected');
    } catch (error) {
      if (ours === null ? overtaken() : ours !== this.generation) return;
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
   * Pairs with what the user pasted: the code alone or any link T3 lets them copy (`readPairingPaste`). The one-time code
   * is exchanged for Mozel's credential with the T3 server on this Mac, at the address in T3's own record.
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
   * Pairs in one press: T3's own CLI issues a one-time code for exactly Mozel's scopes (`t3 auth pairing create --json`,
   * valid five minutes), and Mozel exchanges it at once. The code is never shown, logged or kept, and T3's own files are
   * read only by T3's program.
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
        // Report T3's error line, never its stdout (which would hold the code).
        const why = String(stderr).trim().split('\n').filter((line) => line.trim() !== '').pop()?.slice(0, 200) ?? '';
        const timedOut = Boolean(error && (error as { killed?: boolean }).killed);
        reject(new Error(timedOut ? 'T3 Code’s t3 command did not answer in 45 seconds: paste a code from T3 Code below instead' : `T3 Code’s t3 command made no code${why ? ` (${why})` : ''}: paste one from T3 Code below instead`));
      });
    });
    await this.pairToken(runtime, code);
  }

  /** Checks that T3's server answers at the address of its record (its descriptor), else stops pairing with a message. */
  private async reachable(runtime: T3Runtime): Promise<void> {
    this.runtime = runtime;
    const answer = await this.deps.fetch(`${runtime.origin}/.well-known/t3/environment`, { method: 'GET', headers: { accept: 'application/json' } }).catch(() => null);
    if (!answer?.ok) throw new Error('T3 Code is not running on this Mac: open it, then press Pair again');
    const descriptor = (await answer.json()) as Record<string, unknown>;
    this.environmentId = typeof descriptor['environmentId'] === 'string' ? descriptor['environmentId'] : null;
  }

  /** Exchanges the one-time code for Mozel's credential, stores it, and connects with it. */
  private async pairToken(runtime: T3Runtime, token: string): Promise<void> {
    const credential = await pair(this.deps.fetch, runtime.origin, token, this.deps.label);
    this.credential = credential;
    await this.keep(credential);
    this.disconnect();
    this.enabled = true;
    this.retryDelay = 0;
    await this.connect();
  }

  /** Forgets Mozel's credential. T3's list still names Mozel until it is revoked there (Settings › Sharing & access). */
  async forget(): Promise<void> {
    this.disconnect();
    this.credential = null;
    await this.deps.credentials.write(null);
    this.projects.clear();
    this.lines.clear();
    this.shellSequence = 0;
    for (const threadId of [...this.mirrors.keys()]) this.letGo(threadId);
    this.setState(this.enabled ? 'needs-pairing' : 'off');
    this.deps.listChanged();
  }

  // ----- the list ---------------------------------------------------------------------------------

  /** Follows T3's lists; true once they are there, false when the line went (or the link was turned off) before. */
  private async follow(socket: T3Socket, generation: number): Promise<boolean> {
    // The providers and their models (what a new thread may run on), and T3's defaults.
    let configured: () => void = () => undefined;
    const config = new Promise<void>((resolve) => {
      configured = resolve;
    });
    socket.stream('subscribeServerConfig', {}, (values) => {
      for (const value of values) {
        const item = value as Record<string, unknown>;
        // A snapshot carries `config`, later events carry `payload` (ServerConfigStreamEvent: `providerStatuses` with the whole
        // list, `settingsUpdated`). Both are read so providers' usage limits, status and models stay current.
        const cfg = (item['config'] ?? item['payload'] ?? item) as Record<string, unknown>;
        if (Array.isArray(cfg['providers'])) this.providers = cfg['providers'] as unknown[];
        if (cfg['settings'] && typeof cfg['settings'] === 'object') this.settings = cfg['settings'] as Record<string, unknown>;
        if (Array.isArray(item['providers'])) this.providers = item['providers'] as unknown[];
      }
      configured();
    });
    let synced: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      synced = resolve;
    });
    // Only the first snapshot of a fresh subscription holds the lists. T3 also sends a projects-metadata-only snapshot
    // (empty thread lists, `loadProjectMetadataSnapshot`) after the first one, and as the first item of a resumed
    // subscription before replayed events (T3 0.1.11 may send two snapshots in one chunk). Read as lists, it would empty
    // Mozel's rows.
    const resumed = this.shellSequence > 0;
    let authoritative = false;
    let listed: () => void = () => undefined;
    const list = new Promise<void>((resolve) => {
      listed = resolve;
    });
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
          listed();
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
          // A thread left one of T3's two lists. From the active list it was archived or deleted, and T3 streams nothing more
          // about it (the archive list comes only in the snapshot, `shellStreamItemFromThreadShell`): keep the line as archived
          // and ask T3 once whether the thread still exists, so a deleted one is removed. From the archive list it was
          // restored, and an update in the active list follows.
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
        this.followWorking();
        this.deps.listChanged();
      }
    });
    this.shellStop = shell.stop;
    void shell.ended.then((exit) => {
      if (generation === this.generation && !exit.ok && exit.error !== 'Stopped') socket.close();
    });
    let waited: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all([ready, config]), shell.ended, new Promise((resolve) => (waited = setTimeout(resolve, this.deps.listMs ?? 10_000)))]);
    clearTimeout(waited);
    // A first list still on its way is waited for: "connected" without it would say that T3 has no thread, and every
    // conversation's row would go.
    if (!resumed && !authoritative) await Promise.race([list, shell.ended]);
    if (generation !== this.generation || !socket.open) return false;
    // Resume following the threads open in Mozel, each from its last event.
    for (const [threadId, mirror] of this.mirrors) {
      mirror.stop = null;
      this.subscribe(threadId, mirror);
    }
    return true;
  }

  /**
   * A thread as T3 has it now, with nothing of what was said but its last turns (its whole projection is megabytes for a
   * long one), and without following it. Null when T3 has no such thread: of one that was deleted it tells nothing but the
   * word that all was told. Undefined without an answer of T3's (the line dropped, or it took too long).
   */
  private async snapshotOf(id: string, socket: T3Socket): Promise<Record<string, unknown> | null | undefined> {
    let waited: NodeJS.Timeout | undefined;
    const snapshot = await new Promise<Record<string, unknown> | null | undefined>((resolve) => {
      const stream = socket.stream('orchestration.subscribeThread', { threadId: id, afterSequence: 0, requestCompletionMarker: true, acceptBoundedSnapshot: true }, (values) => {
        for (const value of values as Array<Record<string, unknown>>) {
          if (value['kind'] !== 'snapshot' && value['kind'] !== 'synchronized') continue;
          resolve(value['kind'] === 'snapshot' ? value : null);
          stream.stop();
          return;
        }
      });
      waited = setTimeout(stream.stop, 15_000);
      // (Only T3's own answer has a cause.)
      void stream.ended.then((exit) => resolve(!exit.ok && exit.cause !== null ? null : undefined));
    });
    clearTimeout(waited);
    return snapshot;
  }

  /** T3's own record of a thread; null and undefined as `snapshotOf` says. */
  private async recordOf(id: string, socket: T3Socket): Promise<Record<string, unknown> | null | undefined> {
    const snapshot = await this.snapshotOf(id, socket);
    return snapshot ? (((snapshot['projection'] as Record<string, unknown> | undefined)?.['thread'] ?? null) as Record<string, unknown> | null) : snapshot;
  }

  /** Asks T3 whether a thread that left the active list was archived or deleted. A deleted one leaves Mozel's list. */
  private async stillThere(id: string, socket: T3Socket, generation: number): Promise<void> {
    const thread = await this.recordOf(id, socket);
    if (thread === undefined || generation !== this.generation) return;
    const line = this.lines.get(id);
    if (!line || !line.archived) return;
    if (!thread || thread['deletedAt']) {
      this.lines.delete(id);
      this.drafts.set(line.threadId, '');
      this.deps.removed?.(id, line.title);
    } else {
      // (That record has not all that the list said of it: its tags, its last words.)
      const now = lineOf(thread, 'archive');
      if (now) this.lines.set(id, { ...line, title: now.title, projectId: now.projectId, updatedAt: Math.max(line.updatedAt, now.updatedAt) });
    }
    this.deps.listChanged();
  }

  private keepLine(line: T3Line | null): void {
    if (!line) return;
    const before = this.lines.get(line.id);
    this.lines.set(line.id, line);
    this.deps.heard?.(line, before ?? null);
    const followed = this.mirrors.get(line.threadId);
    if (followed?.loaded) this.hold(line.threadId, followed);
    // Follow a quick chat that has a pending request: Mozel answers its web search or fetch itself and must see the call to know.
    if (line.pending?.blocking && !this.mirrors.has(line.threadId) && isQuickChat(line, this.quickBegun.has(line.threadId))) this.view(line.threadId);
    // An unfollowed thread's shell line reports a request or a finished run: notify the user.
    if (!before || this.mirrors.has(line.threadId)) return;
    if (!before.pending && line.pending?.blocking) this.deps.attention?.(line.threadId, line.title, 'request');
    // Not while T3 still waits on work the run left (a sub-agent, an awaited command): done is reported when that ends.
    else if (before.activity && !line.activity && line.lastRunEnded !== before.lastRunEnded && !line.held) this.deps.attention?.(line.threadId, line.title, line.status === 'failed' ? 'failed' : 'done');
    else if (before.held && !line.held && !line.activity) this.deps.attention?.(line.threadId, line.title, line.status === 'failed' ? 'failed' : 'done');
  }

  /** T3's projects, with their own names and icons. */
  projectList(): T3Project[] {
    return [...this.projects.values()].filter((project) => !project.archived);
  }

  projectOfRoot(root: string): T3Project | null {
    return [...this.projects.values()].find((project) => project.root === root && !project.archived) ?? null;
  }

  /** Every thread on T3's active list, with its project. Which of them stand in Mozel is the user's choice (main/kept-list.ts). */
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

  /** These conversations' lines with their projects, on T3's active list or not; all of the list without `of`. */
  private linesOf(of?: ReadonlySet<string>): Array<T3Line & { root: string; project: T3Project | null }> {
    if (!of) return this.threads();
    return [...of].flatMap((threadId) => {
      const line = this.line(threadId);
      if (!line || line.deleted) return [];
      const project = this.projects.get(line.projectId) ?? null;
      return [{ ...line, project, root: project?.root ?? line.worktreePath ?? '' }];
    });
  }

  /**
   * The conversations' summaries for the sidebar marks (of those named; else of all): followed threads from their full
   * thread, others from the shell.
   */
  summaries(of?: ReadonlySet<string>): ThreadSummary[] {
    const lines = this.linesOf(of);
    // Working sub-agents: as the lead's followed thread reports them (a running `subagent` item names the child), or as the
    // child's own line does. These are the lead's helpers drawn with its figure.
    const busy = this.childrenAtWork(lines);
    // A child followed in Mozel is read from its full thread (its shell line may lag), others from the shell.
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
      // Its name comes from T3's list, and the time is the later of the two, since a list change is a conversation change. The provider comes from the list, the model from the followed thread (it may change
      // mid-thread). A sub-agent's own thread is idle while its lead's run carries its work, so it takes the lead's status.
      const works = busy.has(line.threadId) && summary.status === 'idle' ? { status: 'working' as const, workingSince: summary.workingSince ?? line.updatedAt } : {};
      return { ...summary, ...works, helpers: Math.max(summary.helpers, at), title: line.title, limited: summary.limited ?? line.limitedUntil, updatedAt: Math.max(summary.updatedAt, line.updatedAt), runsOn: { agent: line.providerInstanceId, model: mirror.thread.model ?? line.model } };
    });
  }

  /** The task-shaped facts the sidebar draws each conversation's row from (Mozel creates no task for them). */
  tasks(tabOf: (threadId: string) => string | null, of?: ReadonlySet<string>): Task[] {
    return this.linesOf(of).map((line) => taskOfLine(line, line.project, tabOf(line.threadId), line.project !== null && this.isScratchProject(line.project)));
  }

  /** The project a thread is in, one archived in T3 too. */
  projectOfThread(threadId: string): T3Project | null {
    const line = this.line(threadId);
    return line ? (this.projects.get(line.projectId) ?? null) : null;
  }

  /** Whether T3 still has a thread, asked where its lists do not name it; null without an answer. */
  async has(threadId: string): Promise<boolean | null> {
    const id = t3ThreadIdOf(threadId);
    if (!id) return false;
    if (this.lines.has(id)) return true;
    const socket = this.socket;
    if (!socket?.open) return null;
    const record = await this.recordOf(id, socket);
    if (record === undefined) return null;
    if (!record || record['deletedAt']) return false;
    const line = lineOf(record, 'archive');
    if (line && !this.lines.has(id)) {
      this.lines.set(id, line);
      this.deps.listChanged();
    }
    return true;
  }

  /** T3's "No project" where it exists (requested, or created before and listed): home of quick chats and page questions. */
  scratchProject(): T3Project | null {
    return (this.scratchId ? this.projects.get(this.scratchId) : undefined) ?? [...this.projects.values()].find((project) => isScratchProject(project)) ?? null;
  }

  private isScratchProject(project: T3Project): boolean {
    return project.id === this.scratchId || isScratchProject(project);
  }

  /** T3's archived projects, excluding "No project": read once, for a profile that had them in its own Archived (main/app/host-list.ts). */
  archivedProjects(): T3Project[] {
    return [...this.projects.values()].filter((project) => project.archived && !this.isScratchProject(project));
  }

  /**
   * Creates a T3 project for a folder made or chosen in Mozel, as T3's Add project does (the folder must exist; Mozel
   * creates it first). A folder T3 already lists is left as is; an archived one is restored.
   */
  async addProject(root: string, title: string): Promise<void> {
    this.open();
    if (this.projectOfRoot(root)) return;
    const archived = [...this.projects.values()].find((project) => project.root === root && project.archived && !this.isScratchProject(project));
    if (archived) return void (await this.rpc('projects.mutate', { type: 'project.update', commandId: randomUUID(), projectId: archived.id, archived: false }));
    const made = await this.rpc('projects.mutate', { type: 'project.create', commandId: randomUUID(), projectId: randomUUID(), title: title.trim().slice(0, 80) || path.basename(root) || root, workspaceRoot: root, createWorkspaceRootIfMissing: false, defaultModelSelection: null });
    if (strOf(made['id']) === '') throw new Error('T3 Code made no project for the folder');
  }

  /**
   * A thread's facts as a conversation, without following it: the followed thread once its history arrived, else a
   * placeholder built from T3's list (zero or one turn, whether it works or asks). For state-only reads
   * (a page's own conversation when its tab closes).
   */
  facts(threadId: string): AgentThread | undefined {
    const mirror = this.mirrors.get(threadId);
    if (mirror?.loaded) return mirror.thread;
    const line = this.line(threadId);
    if (!line) return undefined;
    const now = Date.now();
    const thread = this.placeholder(line, this.projects.get(line.projectId)?.root ?? '');
    const working = runUnderWay(line);
    const asked = line.lastRunEnded !== null || line.activity !== null;
    return { ...thread, status: working ? 'working' : 'idle', turns: asked ? [{ ...newThread({ id: 'x', presetId: T3_PRESET, driver: thread.driver, cwd: thread.cwd, title: '', access: 'full' }, now).turns[0]!, id: 'line', status: working ? 'running' : 'completed', startedAt: line.workingSince ?? now, endedAt: working ? null : line.lastRunEnded }] : [], requests: line.pending ? [{ id: line.pending.id, kind: 'permission', title: '', detail: '', at: line.pending.at } as unknown as AgentThread['requests'][number]] : [], queue: [] };
  }

  // ----- a thread --------------------------------------------------------------------------------

  private placeholder(line: T3Line, root: string): AgentThread {
    const thread = newThread({ id: line.threadId, presetId: T3_PRESET, driver: driverOfInstance(line.providerInstanceId), cwd: line.worktreePath ?? root, title: line.title, access: 'full' }, Date.now());
    return { ...thread, model: line.model };
  }

  /** The conversation as a page starts showing it. Following starts here (history first, then each change). */
  view(threadId: string): { thread: AgentThread; seq: number; capabilities: AgentCapabilities; catalog: AgentCatalog; agent: string } | null {
    const id = t3ThreadIdOf(threadId);
    const line = id ? this.lines.get(id) : undefined;
    const mirror = this.followThread(threadId, line);
    if (!mirror) return null;
    mirror.viewedAt = Date.now();
    mirror.shown = true;
    void this.readHistory(threadId, mirror);
    void this.fillOutputs(threadId, mirror);
    // A held pick of another provider's model is what the bar shows (as T3's composer shows its draft's).
    const instanceId = mirror.next?.instanceId ?? line?.providerInstanceId ?? mirror.t3.thread?.providerInstanceId ?? '';
    const provider = this.provider(instanceId);
    const catalog = this.catalogOf(provider, mirror.thread.cwd);
    if (instanceId !== '') catalog.provider = { instanceId, name: strOf(provider?.['displayName'], instanceId), mark: strOf(provider?.['driver'], instanceId), pending: mirror.next !== null };
    // Model names of every provider T3 lists (an earlier turn may have run on another provider).
    const names: Record<string, string> = {};
    for (const one of this.providers) for (const model of Array.isArray((one as Record<string, unknown>)['models']) ? ((one as Record<string, unknown>)['models'] as Array<Record<string, unknown>>) : []) if (typeof model['slug'] === 'string' && typeof model['name'] === 'string' && !(model['slug'] in names)) names[model['slug']] = model['name'];
    if (Object.keys(names).length > 0) catalog.names = names;
    return { thread: { ...mirror.thread, draft: this.drafts.get(threadId), stash: mirror.stash }, seq: mirror.seq, capabilities: this.capabilitiesOf(), catalog, agent: `${strOf(provider?.['displayName'], 'Agent')} · T3 Code` };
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

  /** Follows a thread (its history, then each change), as a page that shows it or a run at work needs. */
  private followThread(threadId: string, line: T3Line | undefined): Mirror | null {
    let mirror = this.mirrors.get(threadId);
    if (!mirror) {
      if (!line) return null;
      const root = this.projects.get(line.projectId)?.root ?? '';
      mirror = { t3: new T3Thread(), thread: this.placeholder(line, root), seq: this.numbered.get(threadId) ?? 0, stop: null, loaded: false, paging: false, later: null, older: null, shown: false, filling: false, missed: new Set(), stash: '', next: null, viewedAt: Date.now(), inherited: null, inheriting: false };
      // A link request is answered with `peerLinks.answerRequest`, which T3 allows only for sessions with `access:write`
      // (a scope Mozel does not request). Without it the card says to answer in T3 Code.
      mirror.t3.linksAnswerable = this.granted().includes('access:write');
      this.mirrors.set(threadId, mirror);
      this.trim();
    }
    if (!mirror.stop) this.subscribe(threadId, mirror);
    return mirror;
  }

  /** The sub-agents at work as their leads' followed threads report them (a running `subagent` item names the child). */
  private childrenAtWork(lines: readonly T3Line[]): Set<string> {
    const busy = new Set<string>();
    /** The children by their leads, sorted out once a running item names none. */
    let children: Map<string, T3Line[]> | null = null;
    for (const [lead, mirror] of this.mirrors) {
      for (const one of mirror.t3.subagentsAtWork()) {
        if (one.child) {
          busy.add(mozelThreadId(one.child));
          continue;
        }
        // No child named: take this lead's newest child with the item's title.
        if (!children) {
          children = new Map();
          for (const line of lines) if (line.subagentOf) children.set(line.subagentOf, [...(children.get(line.subagentOf) ?? []), line]);
        }
        const named = (children.get(lead) ?? []).filter((line) => line.title === one.title && !busy.has(line.threadId)).sort((a, b) => b.createdAt - a.createdAt)[0];
        if (named) busy.add(named.threadId);
      }
    }
    return busy;
  }

  /**
   * Follows the leads at work that have sub-agents, and their sub-agents at work, shown in a page or not. The page reads
   * only the conversations it draws (renderer/components/conversation.ts), and what the sidebar says of a team is known
   * only from followed threads: which helpers are at work comes from the lead's own thread (a helper's own line stays idle
   * while its lead's run carries its work), and what a helper waits on from the helper's (`summaries`). Requests and
   * ends of runs of other threads are told from their lines alone (`keepLine`). A followed thread at rest is let go again
   * by `trim` beyond FOLLOWED_MAX.
   */
  private followWorking(): void {
    if (!this.socket?.open) return;
    const lines = [...this.lines.values()].filter((line) => !line.archived && !line.deleted && line.settled === null && this.deps.here?.(line.subagentOf ?? line.threadId) !== false);
    const leads = new Set<string>();
    for (const line of lines) if (line.subagentOf) leads.add(line.subagentOf);
    for (const line of lines) if (leads.has(line.threadId) && !line.subagentOf && !this.mirrors.has(line.threadId) && summaryOfLine(line, '').status === 'working') this.followThread(line.threadId, line);
    const children = this.childrenAtWork(lines);
    for (const line of lines) if (line.subagentOf && children.has(line.threadId) && !this.mirrors.has(line.threadId)) this.followThread(line.threadId, line);
  }

  private trim(): void {
    if (this.mirrors.size <= FOLLOWED_MAX) return;
    // A helper's own thread rests while its lead's run carries it: it is at work all the same.
    const helpers = this.childrenAtWork([...this.lines.values()]);
    for (const threadId of toLetGo(this.mirrors, FOLLOWED_MAX, (one) => helpers.has(one) || this.deps.shown?.(one) === true)) this.letGo(threadId);
  }

  /** The last event's number of each thread let go of: followed again, it goes on from there, so that a page's old copy never passes for the new. */
  private readonly numbered = new Map<string, number>();

  private letGo(threadId: string): void {
    const mirror = this.mirrors.get(threadId);
    if (!mirror) return;
    mirror.stop?.();
    this.numbered.set(threadId, mirror.seq);
    this.mirrors.delete(threadId);
  }

  private capabilitiesOf(): AgentCapabilities {
    // Branching is T3's fork (`thread.fork`). Rewind is not offered (T3's rollback stays in T3). As in T3's composer: Return
    // steers a running run (its default `followUpBehavior`), a prompt is at most 120,000 characters
    // (`PROVIDER_SEND_TURN_MAX_PROMPT_CHARS`), and /clear starts a fresh session with the next message.
    return { steer: true, images: this.serverCapabilities['attachmentUploads'] === true, plan: true, access: ['supervised', 'accept-edits', 'auto', 'full'], refusalWords: true, fork: true, followUp: 'steer', limit: PROMPT_MAX, fresh: 'next' };
  }

  /** A page the agent rendered (html_render): its HTML, read from the address T3 signs for it, as T3's client reads it. */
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

  /** Plan limits of the thread's provider as T3 last reported them (`usageLimits`). */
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
   * What the thread's provider offers as T3 reports it: models with their efforts, and commands and skills for the
   * thread's folder (T3 scans each workspace, `workspaceSnapshots` by cwd), else the machine-wide ones.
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
    // As T3's `$` menu lists them: user-invocable (`userInvocable: false` is agent-only), enabled, each name once.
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

  /** Done now, or once the thread is whole again where it is being put together. */
  private whenWhole(mirror: Mirror, act: () => void): void {
    if (mirror.later) mirror.later.push(act);
    else act();
  }

  private took(threadId: string, mirror: Mirror, value: unknown): void {
    if (mirror.later) return void mirror.later.push(() => (this.mirrors.get(threadId) === mirror ? this.took(threadId, mirror, value) : undefined));
    const item = value as Record<string, unknown>;
    if (item['kind'] === 'snapshot') {
      const events = mirror.t3.snapshot(item['projection'], typeof item['snapshotSequence'] === 'number' ? item['snapshotSequence'] : 0);
      this.rebuild(threadId, mirror, events);
      mirror.loaded = true;
      this.tellAgain(threadId, mirror);
      this.hold(threadId, mirror);
      // A long thread opens on its last turns. Older pages are read in the background, where a page shows it.
      mirror.older = item['hasMoreHistory'] === true && typeof item['historyCursor'] === 'string' ? item['historyCursor'] : null;
      void this.readHistory(threadId, mirror);
      const fork = mirror.t3.thread?.forkedFrom ?? null;
      if (fork && !mirror.inherited && !mirror.inheriting) void this.inherit(threadId, mirror, fork);
      void this.fillOutputs(threadId, mirror);
      // The helpers a lead had at work when it was followed are followed too.
      this.followWorking();
      this.deps.listChanged();
      return;
    }
    const before = mirror.thread;
    for (const event of mirror.t3.take(value)) if (!this.allowsItself(threadId, mirror, event)) this.apply(threadId, mirror, event);
    if (mirror.thread !== before) {
      // A run that ended while T3 waits on work it left (a sub-agent, an awaited command) still counts as working.
      this.hold(threadId, mirror);
      void this.fillOutputs(threadId, mirror);
      // A lead that began or ended a helper: the helpers at work are followed too.
      const event = (item['event'] ?? {}) as Record<string, unknown>;
      if (event['type'] === 'turn-item.updated' && ((event['payload'] ?? {}) as Record<string, unknown>)['type'] === 'subagent') this.followWorking();
      this.heard(threadId, before, mirror.thread);
    }
  }

  /** Marks the followed thread as working while T3 waits on work its run left (`pendingBackgroundTasks`), in T3's words. */
  private hold(threadId: string, mirror: Mirror): void {
    const id = t3ThreadIdOf(threadId);
    const held = (id ? this.lines.get(id)?.held : null) ?? null;
    const was = mirror.held ?? null;
    const event = heldStatus(mirror.thread, held, was);
    mirror.held = held;
    if (event) this.apply(threadId, mirror, event);
    if (was !== null && held === null && mirror.thread.turns.at(-1)?.status !== 'running') this.deps.attention?.(threadId, mirror.thread.title, 'done');
  }

  /** Rebuilds a thread from its entities. The page's copy no longer matches main's, so it reloads. */
  private rebuild(threadId: string, mirror: Mirror, events: AgentEvent[]): void {
    this.rebuilt(mirror, reduceThreadAll(this.blank(mirror), events.filter((event) => !this.allowsItself(threadId, mirror, event)), Date.now()));
  }

  /**
   * The same after its older history came, a piece at a time: for thousands of entries it takes a tenth of a second, and
   * everything the user does in the window goes through this thread. What happens meanwhile waits until it is whole.
   */
  private async rebuildInPieces(threadId: string, mirror: Mirror): Promise<void> {
    const later: Array<() => void> = (mirror.later = []);
    try {
      const thread = threadInParts(this.blank(mirror));
      let began = performance.now();
      for (const events of mirror.t3.retold()) {
        thread.take(events.filter((event) => !this.allowsItself(threadId, mirror, event)), Date.now());
        if (performance.now() - began < PIECE_MS) continue;
        await new Promise((resolve) => setImmediate(resolve));
        if (this.mirrors.get(threadId) !== mirror) return;
        began = performance.now();
      }
      this.rebuilt(mirror, thread.whole());
      this.tellAgain(threadId, mirror);
    } finally {
      mirror.later = null;
      if (this.mirrors.get(threadId) === mirror) this.hold(threadId, mirror);
      for (const act of later) act();
    }
  }

  /** A thread with nothing in it yet, as the list names it. */
  private blank(mirror: Mirror): AgentThread {
    const line = this.lines.get(t3ThreadIdOf(mirror.thread.id) ?? '');
    return line ? this.placeholder(line, this.projects.get(line.projectId)?.root ?? mirror.thread.cwd) : { ...mirror.thread, entries: [], turns: [], requests: [], queue: [] };
  }

  private rebuilt(mirror: Mirror, thread: AgentThread): void {
    // A branch shows its parent's history first, as T3's client does.
    if (mirror.inherited) thread = { ...thread, turns: [...mirror.inherited.turns, ...thread.turns], entries: [...mirror.inherited.entries, ...thread.entries] };
    // A pick of another provider's that waits for the next message is still the one shown.
    if (mirror.next) thread = reduceThread(thread, { type: 'settings', model: mirror.next.model, effort: effortOf(mirror.next.options) }, Date.now());
    // Every turn told again ended a moment ago: whether one is unread is T3's word.
    mirror.thread = reduceThread(thread, { type: mirror.t3.unseenAfterSnapshot() ? 'unseen' : 'seen' }, Date.now());
  }

  /**
   * Reads what a branch began with, once: those turns and entries come first in the branch, as T3's client shows a fork.
   */
  private async inherit(threadId: string, mirror: Mirror, fork: { threadId: string; runId: string }): Promise<void> {
    mirror.inheriting = true;
    try {
      const inherited = await this.begunWith(threadId, mirror, fork);
      if (!inherited || this.mirrors.get(threadId) !== mirror) return;
      this.whenWhole(mirror, () => {
        mirror.inherited = inherited;
        mirror.thread = { ...mirror.thread, turns: [...inherited.turns, ...mirror.thread.turns], entries: [...inherited.entries, ...mirror.thread.entries] };
        this.tellAgain(threadId, mirror);
        this.deps.listChanged();
      });
    } catch (error) {
      console.warn('[t3] what a branch came from could not be read:', error instanceof Error ? error.message : error);
    } finally {
      mirror.inheriting = false;
    }
  }

  /**
   * A fork's parent (snapshot and older pages, as for any thread) cut at the fork's run, after what the parent itself
   * began with where it is a branch too.
   */
  private async begunWith(threadId: string, mirror: Mirror, fork: { threadId: string; runId: string }, seen: ReadonlySet<string> = new Set()): Promise<Mirror['inherited']> {
    const socket = this.socket;
    if (!socket?.open || seen.has(fork.threadId) || seen.size >= FORKS_MAX) return null;
    const parent = new T3Thread();
    const first = await this.snapshotOf(fork.threadId, socket);
    if (!first || this.mirrors.get(threadId) !== mirror) return null;
    parent.snapshot(first['projection'], typeof first['snapshotSequence'] === 'number' ? first['snapshotSequence'] : 0);
    let next: string | null = first['hasMoreHistory'] === true && typeof first['historyCursor'] === 'string' ? first['historyCursor'] : null;
    // As many pages as any long thread is given, counted from the fork's run: what is newer than it is not the branch's.
    for (let page = 0; next && page < HISTORY_PAGES_MAX && this.mirrors.get(threadId) === mirror; page += parent.has(fork.runId) ? 1 : 0) {
      const body = (await this.httpGet(`/api/orchestration/threads/${encodeURIComponent(fork.threadId)}/history?cursor=${encodeURIComponent(next)}`)) as Record<string, unknown> | null;
      if (!body) break;
      parent.addHistory(Array.isArray(body['items']) ? (body['items'] as unknown[]) : []);
      next = body['hasMoreHistory'] === true && typeof body['nextCursor'] === 'string' && body['nextCursor'] !== next ? body['nextCursor'] : null;
    }
    const now = Date.now();
    const source = reduceThreadAll(newThread({ id: mozelThreadId(fork.threadId), presetId: T3_PRESET, driver: mirror.thread.driver, cwd: mirror.thread.cwd, title: '', access: 'full' }, now), parent.again(), now);
    const further = next === null ? (parent.thread?.forkedFrom ?? null) : null;
    const before = further ? await this.begunWith(threadId, mirror, further, new Set([...seen, fork.threadId])) : null;
    const turns = [...(before?.turns ?? []), ...source.turns];
    const at = turns.findIndex((turn) => turn.id === parent.turnOf(fork.runId));
    const kept = (at === -1 ? turns : turns.slice(0, at + 1)).map((turn) => (turn.status === 'running' ? { ...turn, status: 'completed' as const, endedAt: turn.endedAt ?? now } : turn));
    const ids = new Set(kept.map((turn) => turn.id));
    return { turns: kept, entries: [...(before?.entries ?? []), ...source.entries].filter((entry) => ids.has(entry.turn)), sources: [{ id: fork.threadId, t3: parent }, ...(before?.sources ?? [])] };
  }

  /** The threads a followed thread's turns are held by: itself, then what it branched off from. */
  private holders(threadId: string): Holder[] {
    const mirror = this.mirrors.get(threadId);
    const id = t3ThreadIdOf(threadId);
    return mirror && id ? [{ id, t3: mirror.t3 }, ...(mirror.inherited?.sources ?? [])] : [];
  }

  /** The one a turn's run is of. */
  private holderOf(threadId: string, turnId: string): Holder | null {
    return this.holders(threadId).find((one) => one.t3.runOfTurn(turnId) !== null) ?? null;
  }

  /**
   * A quick chat's web search or web fetch (shared/quick-chat.ts) is allowed by Mozel itself, once, and the request never
   * shows in the conversation (no card, no "waits"). Its call shows in the turn like any web search. Any other request,
   * and any request of another thread, is for the user. If the answer does not reach T3, the request is shown after all
   * so the run never waits on an invisible card.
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
    // Skip a sequence number so the page's copy (renderer/lib/threads.ts) reloads the whole thread.
    mirror.seq += 2;
    this.deps.event(threadId, mirror.seq, { type: 'reread' });
  }

  private apply(threadId: string, mirror: Mirror, event: AgentEvent): void {
    if (mirror.later) return void mirror.later.push(() => (this.mirrors.get(threadId) === mirror ? this.apply(threadId, mirror, event) : undefined));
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
    // Done waits while T3 still waits on work the run left: `hold` reports it when that ends.
    if (last && last.status !== 'running' && before.turns.at(-1)?.status === 'running' && (last.status === 'failed' || !this.mirrors.get(threadId)?.held)) this.deps.attention?.(threadId, after.title, last.status === 'failed' ? 'failed' : 'done');
    if (JSON.stringify(summaryOf(before)) !== JSON.stringify(summaryOf(after))) this.deps.listChanged();
  }

  /**
   * Reads the older pages of a thread a page shows, up to HISTORY_PAGES_MAX. The thread is put together again, and read
   * again by the page, once, after the last of them (or a failed one): each time is the whole thread.
   */
  private async readHistory(threadId: string, mirror: Mirror): Promise<void> {
    if (mirror.older === null || mirror.paging || !mirror.shown || !this.credential || !this.runtime) return;
    mirror.paging = true;
    let next: string | null = mirror.older;
    mirror.older = null;
    let added = false;
    try {
      for (let page = 0; next && page < HISTORY_PAGES_MAX && this.mirrors.get(threadId) === mirror; page += 1) {
        const body = (await this.httpGet(`/api/orchestration/threads/${encodeURIComponent(t3ThreadIdOf(threadId) ?? '')}/history?cursor=${encodeURIComponent(next)}`)) as Record<string, unknown> | null;
        if (!body) throw new Error('T3 Code did not send the page');
        mirror.t3.addHistory(Array.isArray(body['items']) ? (body['items'] as unknown[]) : []);
        added = true;
        next = body['hasMoreHistory'] === true && typeof body['nextCursor'] === 'string' ? body['nextCursor'] : null;
      }
    } catch (error) {
      console.warn('[t3] older history could not be read:', error instanceof Error ? error.message : error);
      // Read on from here when the thread is shown again.
      mirror.older = next;
    } finally {
      mirror.paging = false;
      if (added && this.mirrors.get(threadId) === mirror) await this.rebuildInPieces(threadId, mirror);
    }
  }

  /** Items being asked for whole (`readItem`), by thread and item. */
  private readonly asked = new Map<string, Promise<void>>();

  /**
   * Reads an item whole that T3 sent without its output, answer or diff (`getTurnItem`), and tells its call again. A
   * failure is told to whoever asked; the next ask tries again.
   */
  private readItem(threadId: string, mirror: Mirror, itemId: string, from: Holder | undefined = this.holders(threadId)[0]): Promise<void> {
    const socket = this.socket;
    if (!from || !socket?.open) return Promise.reject(new Error('T3 Code is not connected'));
    const key = `${threadId}\u0000${itemId}`;
    const under = this.asked.get(key);
    if (under) return under;
    const reading = socket
      .call('orchestration.getTurnItem', { threadId: from.id, itemId }, 15_000)
      .then((item) => {
        const found = item && typeof item === 'object' ? ((item as Record<string, unknown>)['item'] ?? item) : null;
        if (!found) throw new Error('T3 Code did not send it');
        return new Promise<void>((resolve) => {
          this.whenWhole(mirror, () => {
            resolve();
            if (this.mirrors.get(threadId) !== mirror) return;
            for (const event of from.t3.whole(found)) this.apply(threadId, mirror, event);
            // (What a branch began with stands first: kept as read, for when the thread is put together again.)
            if (mirror.inherited && from.t3 !== mirror.t3) mirror.inherited.entries = mirror.thread.entries.slice(0, mirror.inherited.entries.length);
          });
        });
      })
      .finally(() => this.asked.delete(key));
    this.asked.set(key, reading);
    return reading;
  }

  /** What the last run's commands printed is read at once, where a page shows the thread; everything else when asked for. */
  private async fillOutputs(threadId: string, mirror: Mirror): Promise<void> {
    if (!mirror.shown || mirror.filling) return;
    mirror.filling = true;
    try {
      while (this.socket?.open && this.mirrors.get(threadId) === mirror) {
        const next = mirror.t3.withheldNow().find((itemId) => !mirror.missed.has(itemId));
        if (next === undefined) return;
        // One T3 does not give is not asked for again by itself; opening the call asks once more.
        await this.readItem(threadId, mirror, next).catch(() => mirror.missed.add(next));
      }
    } finally {
      mirror.filling = false;
    }
  }

  /** A call's output, answer or diff that T3 kept, read when the call is opened (`agent:call-whole`). */
  async callWhole(threadId: string, entryId: string): Promise<void> {
    const mirror = this.mirrors.get(threadId);
    for (const from of mirror ? this.holders(threadId) : []) {
      const itemId = from.t3.withheldItem(entryId);
      if (itemId !== null) return this.readItem(threadId, mirror!, itemId, from);
    }
    throw new Error('T3 Code has nothing more of that call');
  }

  /** Everything T3 kept of a followed thread, read before it is saved to a file. What cannot be read is left out. */
  async readWhole(threadId: string): Promise<void> {
    const mirror = this.mirrors.get(threadId);
    if (!mirror) return;
    const shown = new Set(mirror.thread.entries.filter((entry) => entry.kind === 'tool' && entry.left).map((entry) => entry.id));
    const left = this.holders(threadId).flatMap((from) => from.t3.withheldItems().filter((itemId) => shown.has(shortId('c', itemId))).map((itemId) => ({ itemId, from })));
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let one = left.shift(); one; one = left.shift()) await this.readItem(threadId, mirror, one.itemId, one.from).catch(() => undefined);
      }),
    );
  }

  /** The renewal under way (`freshCredential`), one for every page asked for meanwhile. */
  private renewing: Promise<T3Credential> | null = null;

  /** The credential with a token T3 still takes: one lives an hour, and the open socket outlives it. `refused`: the token T3 did not take. */
  private async freshCredential(refused?: string): Promise<T3Credential | null> {
    const now = this.credential;
    if (!now || now.kind !== 'dpop' || (now.token !== refused && now.expiresAt >= Date.now() + 60_000)) return now;
    this.renewing ??= renew(this.deps.fetch, now)
      .then(async (next) => {
        // (Forgotten or paired anew meanwhile: the new token is no one's.)
        if (this.credential !== now) return next;
        this.credential = next;
        await this.keep(next);
        return next;
      })
      .finally(() => (this.renewing = null));
    return this.renewing;
  }

  private async httpGet(route: string): Promise<unknown> {
    const origin = this.runtime?.origin;
    if (!origin) return null;
    const url = `${origin}${route}`;
    const ask = (credential: T3Credential): ReturnType<Fetch> => {
      const headers: Record<string, string> = { accept: 'application/json', 'x-t3-orchestration-protocol': String(T3_PROTOCOL) };
      if (credential.kind === 'dpop' && credential.key) {
        headers['authorization'] = `DPoP ${credential.token}`;
        headers['dpop'] = dpopProof(credential.key, 'GET', url, credential.token);
      } else headers['authorization'] = `Bearer ${credential.token}`;
      return this.deps.fetch(url, { method: 'GET', headers });
    };
    const credential = await this.freshCredential();
    if (!credential) return null;
    let answer = await ask(credential);
    if (answer.status === 401 && credential.kind === 'dpop') {
      const renewed = await this.freshCredential(credential.token);
      if (renewed) answer = await ask(renewed);
    }
    return answer.ok ? answer.json() : null;
  }

  // ----- user actions ----------------------------------------------------------------------------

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
   * Sends a user message: into the running run when steering, queued after it otherwise, or a new run when idle. A
   * message that starts a fresh session (armed by `/clear`) carries T3's `freshContext` and never steers (T3's composer
   * queues it).
   */
  async send(threadId: string, message: { text: string; steer: boolean; images?: ReadonlyArray<{ mediaType: string; data: string }>; context?: unknown; fresh?: boolean }): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    refuseLong(message.text);
    // One archived in T3 goes on there too: T3 tells nothing more of a thread in its archive.
    if (this.lines.get(id)?.archived) await this.command(socket, { type: 'thread.unarchive', threadId: id });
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
      // As T3's composer: "auto" when idle or working (T3 decides by its settings), "steer" into the running run.
      ...(active && steer ? { deliveryIntent: 'steer', dispatchMode: { type: 'steer_active', targetRunId: active } } : active ? { dispatchMode: { type: 'queue_after_active' } } : { deliveryIntent: 'auto', dispatchMode: { type: 'start_immediately' } }),
    });
    if (mirror) mirror.next = null;
  }

  /**
   * Stores a message's images as T3 attachments first (`assets.persistChatAttachments`, as T3's composer does, also
   * before the thread exists), so the message names T3's assets and they show in T3's clients.
   */
  private async upload(socket: T3Socket, threadId: string, messageId: string, images: ReadonlyArray<{ mediaType: string; data: string; name?: string; source?: Record<string, unknown> }>): Promise<unknown[]> {
    if (images.length === 0) return [];
    const ending: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
    // A `source` of kind snap-shot marks the image as a T3 SnapShot (`UploadChatImageAttachment.source`): T3's clients
    // show a chip with the app's name, and the agent reads its text.
    const answer = (await socket.call('assets.persistChatAttachments', {
      threadId,
      messageId,
      attachments: images.map((image, index) => ({ type: 'image', name: image.name ?? `picture-${index + 1}.${ending[image.mediaType] ?? 'png'}`, mimeType: image.mediaType, sizeBytes: Buffer.from(image.data, 'base64').length, dataUrl: `data:${image.mediaType};base64,${image.data}`, ...(image.source ? { source: image.source } : {}) })),
    })) as Record<string, unknown> | null;
    return Array.isArray(answer?.['attachments']) ? (answer['attachments'] as unknown[]) : [];
  }

  /**
   * An image from a user message: T3 signs a short-lived address for it (`assets.createUrl`, as its client does when
   * drawing the message), and the bytes are read from there for the page. Nothing is kept.
   */
  async image(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null> {
    if (!T3_ATTACHMENT_ID.test(name)) return null;
    const { socket } = this.need(threadId);
    const minted = (await socket.call('assets.createUrl', { resource: { _tag: 'attachment', attachmentId: name, disposition: 'inline' } }, 15_000).catch(() => null)) as Record<string, unknown> | null;
    const relative = typeof minted?.['relativeUrl'] === 'string' ? minted['relativeUrl'] : '';
    const origin = this.runtime?.origin;
    // Only a T3 asset path on T3's own origin (AssetCreateUrlResult.relativeUrl).
    if (!origin || !/^\/api\/assets\/[\w.-]+\/[^/\\?#\s]+$/.test(relative)) return null;
    const answer = await this.deps.fetch(`${origin}${relative}`, { method: 'GET', headers: {} }).catch(() => null);
    return answer?.ok ? pictureOf(answer) : null;
  }

  /** Stops the running run (T3's Stop: the thread's when possible, else the run's). */
  async interrupt(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const run = mirror?.t3.activeRun() ?? null;
    // A run that did not stop when asked: a second Stop forces it, as T3's Force stop does, where T3 allows. The run is
    // named so a newer run is never the one stopped.
    const stuck = mirror?.t3.unresponsiveRun() ?? null;
    if (stuck && this.serverCapabilities['threadForceStop'] === true) {
      await this.rpc('orchestration.forceStopThread', { threadId: id, runId: stuck });
      return;
    }
    if (this.serverCapabilities['threadStop'] === true || !run) await this.command(socket, { type: 'thread.stop', threadId: id });
    else await this.command(socket, { type: 'run.interrupt', threadId: id, runId: run });
  }

  /**
   * Sends the user's answer to a secret the agent requested through T3 (`secret_request`, docs/SECURITY.md "Secrets an
   * agent asks for"): the values typed on the card, or null for Decline, sent once with `secrets.answerRequest` and
   * nowhere else. Nothing here keeps them (no field, log or event), and a failure reports only T3's known error words,
   * never the call's cause, which contains the request. Only a card pending in this conversation is answered.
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
      // No cause, deliberately: T3's error may quote the request and so the value (docs/SECURITY.md).
      // eslint-disable-next-line preserve-caught-error
      throw new Error(cardFailureWords(error instanceof T3CallError ? error.cause : null));
    }
  }

  /** Sends the user's answer to a request in the turn: an approval (with text where T3 accepts it), a question, a plan. */
  async answer(threadId: string, answer: AgentAnswer): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    if (!mirror) throw new Error('This conversation is not open');
    const plan = mirror.t3.planOf(answer.requestId);
    if (plan !== null) {
      if (answer.choice === 'deny') return;
      // Implementing a plan, as T3's "Implement" does: leave plan mode and send the plan with the message.
      await this.command(socket, { type: 'thread.interaction-mode.set', threadId: id, interactionMode: 'default' });
      await this.command(socket, { type: 'message.dispatch', createdBy: 'user', creationSource: 'web', threadId: id, messageId: randomUUID(), text: answer.plan ?? 'Implement the plan.', attachments: [], sourcePlanRef: { threadId: id, planId: plan }, deliveryIntent: 'auto', dispatchMode: { type: 'start_immediately' } });
      return;
    }
    // A report for the T3 team, or a link to another machine, use T3's own calls. Secrets never come this way: values and
    // declines go through `answerSecret`.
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
    // A question dismissed unanswered (the card's Dismiss) uses T3's own command.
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
        // T3 takes an option's value where it gave one (else its label), and a list for a multi-select question.
        answers[mirror.t3.questionIdOf(answer.requestId, question.id)] = question.multi ? labels.map((label) => mirror.t3.optionValue(answer.requestId, question.id, label)) : mirror.t3.optionValue(answer.requestId, question.id, labels[0] ?? '');
      }
      await this.command(socket, { type: 'runtime-request.respond', threadId: id, requestId, answers });
      return;
    }
    // The scopes are T3's decisions: Once accepts, This session accepts for the session, Always accepts always.
    const decision = answer.option && ['accept', 'acceptForSession', 'acceptAlways', 'decline', 'cancel'].includes(answer.option) ? answer.option : answer.reach === 'everywhere' ? 'acceptAlways' : answer.choice === 'allow-session' || answer.reach === 'conversation' ? 'acceptForSession' : answer.choice === 'deny' ? 'decline' : 'accept';
    const feedback = answer.text && answer.text.trim() !== '' && mirror.t3.takesFeedback(answer.requestId) ? answer.text.trim() : undefined;
    await this.command(socket, { type: 'runtime-request.respond', threadId: id, requestId, decision, ...(feedback ? { feedback } : {}) });
    // Where T3 accepts no text with a decline, the text goes into the running run (T3's composer steers it, redirecting
    // the agent now), or as the next message when nothing runs.
    if (answer.text && answer.text.trim() !== '' && !feedback && decision === 'decline') await this.send(threadId, { text: answer.text.trim(), steer: true });
  }

  /**
   * Applies a bar change: model, effort, access, plan mode. Another provider's model (`instance`) is held for the next
   * message as T3's composer does. A model of the thread's own provider, or an effort, is set at once
   * (`thread.model-selection.set`) and drops any held pick.
   */
  async configure(threadId: string, patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; instance?: string }): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    const line = this.lines.get(id);
    if (patch.access) await this.command(socket, { type: 'thread.runtime-mode.set', threadId: id, runtimeMode: MODE_OF_ACCESS[patch.access] });
    if (patch.plan !== undefined) await this.command(socket, { type: 'thread.interaction-mode.set', threadId: id, interactionMode: patch.plan ? 'plan' : 'default' });
    const own = line?.providerInstanceId ?? mirror?.t3.thread?.providerInstanceId ?? 'claudeAgent';
    // An effort alone applies to the shown model (the held pick's). A model without an instance is the thread's own provider's.
    const target = patch.instance ?? (patch.model !== undefined ? own : (mirror?.next?.instanceId ?? own));
    if (target !== own && (patch.model !== undefined || patch.effort !== undefined || patch.instance !== undefined)) {
      if (!mirror) throw new Error('Open the conversation first');
      // T3's wording when the thread cannot switch (getStartedThreadModelChangeBlockReason).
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
    // Back on the thread's own provider: drop the held pick (T3's composer replaces its draft selection).
    const dropped = mirror?.next ?? null;
    if (mirror && dropped && (patch.model !== undefined || patch.instance !== undefined)) {
      mirror.next = null;
      const facts = mirror.t3.thread;
      this.apply(threadId, mirror, { type: 'settings', model: facts?.model ?? line?.model ?? null, effort: effortOf(facts?.options ?? []) });
    }
    if (patch.model !== undefined || patch.effort !== undefined) {
      const facts = mirror?.t3.thread;
      // (T3's threads always name a model: the default is the provider's own.)
      const model = patch.model === undefined ? (facts?.model ?? line?.model ?? null) : (patch.model ?? this.defaultModelOf(own));
      if (!model) throw new Error('T3 Code names no default model for this agent: pick one by its name');
      const options = (facts?.options ?? []).filter((one) => !EFFORT_OPTIONS.includes(one.id));
      const effortId = this.effortIdOf(line?.providerInstanceId ?? facts?.providerInstanceId ?? '', model);
      const effort = patch.effort === undefined ? effortOf(facts?.options ?? []) : patch.effort;
      if (effort && effortId) options.push({ id: effortId, value: effort });
      await this.command(socket, { type: 'thread.model-selection.set', threadId: id, modelSelection: { instanceId: line?.providerInstanceId ?? facts?.providerInstanceId ?? 'claudeAgent', model, options } });
    }
  }

  /**
   * Models T3 offers for small jobs (`AgentHost.modelCatalog`): every enabled, ready provider instance with its models as
   * T3 lists them (slug, name, aliases, default, efforts).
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
   * The other providers a thread can switch to, as T3's composer offers them when the thread supports a handoff
   * (`supportsProviderSwitchingViaHandoff`): every enabled, ready, available instance with models, except the one the bar
   * shows. Where the thread cannot switch, T3's reason.
   */
  providerChoices(threadId: string): AgentProviderChoices {
    const id = t3ThreadIdOf(threadId);
    const mirror = this.mirrors.get(threadId);
    if (!id || !mirror?.loaded) return { offered: [], why: null };
    if (!mirror.t3.providerHandoff()) return { offered: [], why: 'Start a new chat to switch providers' };
    const shown = mirror.next?.instanceId ?? this.lines.get(id)?.providerInstanceId ?? mirror.t3.thread?.providerInstanceId ?? '';
    return { offered: this.offeredProviders().filter((one) => one.instanceId !== shown), why: null };
  }

  /** Every provider instance T3's picker allows: enabled, ready, available, with models. */
  private offeredProviders(): AgentProviderChoices['offered'] {
    return this.providers
      .map((one) => one as Record<string, unknown>)
      .filter((one) => one['enabled'] === true && one['status'] === 'ready' && one['availability'] !== 'unavailable' && typeof one['instanceId'] === 'string')
      .map((one) => ({ instanceId: strOf(one['instanceId']), name: strOf(one['displayName'], strOf(one['instanceId'])), mark: strOf(one['driver'], strOf(one['instanceId'])), models: this.catalogOf(one).models }))
      .filter((one) => one.models.length > 0);
  }

  /** The provider's default model (`isDefault`), else its first. */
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

  /** A page's or a board's conversation whose page is gone: settled in T3, whose Settled shelf keeps it. */
  async shelve(threadId: string): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.settle', threadId: id });
  }

  async archive(threadId: string): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.archive', threadId: id });
  }

  /** Deletes a thread from T3 for good: a page's or a board's conversation that never asked anything. */
  async remove(threadId: string): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.delete', threadId: id });
    this.drafts.set(threadId, '');
  }

  /** T3's Mark unread: moves its last visit before the last run's end, so every client shows it unread. */
  async markUnread(threadId: string): Promise<void> {
    const { id, mirror, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.mark-unread', threadId: id });
    if (mirror) this.apply(threadId, mirror, { type: 'unseen' });
  }

  /**
   * Forks a new T3 thread off this one: off a turn, from the run before it (history up to that message); with no turn,
   * from the latest stable point. Named after its source. Returns Mozel's id; the row appears when T3's list names it.
   */
  async fork(threadId: string, turnId: string | null, title?: string): Promise<string> {
    const { id, mirror, socket } = this.need(threadId);
    const line = this.lines.get(id);
    let sourcePoint: Record<string, unknown> = { type: 'latest_stable' };
    let sourceThreadId = id;
    if (turnId !== null) {
      if (!mirror) throw new Error('This conversation is not open');
      const at = mirror.thread.turns.findIndex((turn) => turn.id === turnId);
      if (at === -1) throw new Error('That turn is not there any more');
      const before = mirror.thread.turns.slice(0, at).filter((turn) => turn.status !== 'running').at(-1);
      // A turn the conversation began with is of the thread it branched off from: so is the new branch.
      const holder = before ? this.holderOf(threadId, before.id) : null;
      if (!before || !holder) throw new Error('Nothing was said before that message to branch off from');
      sourcePoint = { type: 'run', runId: holder.t3.runOfTurn(before.id) };
      sourceThreadId = holder.id;
    }
    const targetThreadId = randomUUID();
    const name = (title ?? `${line?.title ?? mirror?.thread.title ?? 'Thread'} (branch)`).trim().slice(0, 200) || 'Branch';
    await this.command(socket, { type: 'thread.fork', createdBy: 'user', creationSource: 'web', sourceThreadId, targetThreadId, sourcePoint, title: name });
    return mozelThreadId(targetThreadId);
  }

  /** A thread's line in T3's list (the row menu reads its states from it), or null if T3 does not list it. */
  line(threadId: string): T3Line | null {
    const id = t3ThreadIdOf(threadId);
    return id ? (this.lines.get(id) ?? null) : null;
  }

  /** Records a visit in T3 when the user viewed the conversation, as T3's own clients do. */
  async seen(threadId: string): Promise<void> {
    const mirror = this.mirrors.get(threadId);
    if (mirror) this.apply(threadId, mirror, { type: 'seen' });
    const id = t3ThreadIdOf(threadId);
    if (!id || !this.socket?.open) return;
    // The page asks at every redraw until T3's next word of the thread (which makes its line anew): told once is enough.
    const line = this.lines.get(id) ?? {};
    if (this.visited.has(line)) return;
    this.visited.add(line);
    await this.command(this.socket, { type: 'thread.visit', threadId: id, visitedAt: new Date().toISOString(), opened: true }).catch(() => this.visited.delete(line));
  }

  draft(threadId: string, text: string, which: 'draft' | 'stash' = 'draft'): void {
    const mirror = this.mirrors.get(threadId);
    if (which === 'draft') this.drafts.set(threadId, text);
    else if (mirror) mirror.stash = text;
  }

  /** Edits, withdraws, or steers now a queued message (a run waiting its turn). */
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

  /** The files a turn changed per T3's checkpoint, and one file's diff between its checkpoints. */
  turnFiles(threadId: string, turnId: string): Array<{ path: string; status: string }> {
    return (this.holderOf(threadId, turnId)?.t3.turnFiles(turnId) ?? []).map((file) => ({ path: file.path, status: file.kind === 'added' ? 'A' : file.kind === 'deleted' ? 'D' : 'M' }));
  }

  async turnDiff(threadId: string, turnId: string, file: string): Promise<string> {
    const { socket } = this.need(threadId);
    const holder = this.holderOf(threadId, turnId);
    const ordinal = holder?.t3.ordinalOfTurn(turnId) ?? null;
    if (!holder || ordinal === null || ordinal < 1) return '';
    // T3's patch for one run (between the checkpoints before and after it, counted in turns), cut to the file's part.
    const answer = (await socket.call('orchestration.getTurnDiff', { threadId: holder.id, fromTurnCount: ordinal - 1, toTurnCount: ordinal }, 20_000).catch(() => null)) as Record<string, unknown> | null;
    return typeof answer?.['diff'] === 'string' ? fileSection(answer['diff'], file) : '';
  }

  // ----- unavailable -----------------------------------------------------------------------------

  /**
   * Why nothing can be asked of T3 now, worded for the caller (null while connected). Every conversation starts through
   * T3, so the card, a schedule, a rule or a page question shows this when it cannot.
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

  /** The scopes T3 granted. Settings › Agents › T3 Code lists any missing ones; "Pair again" grants them. */
  granted(): string[] {
    return scopesOf(this.credential?.scope ?? '');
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

  /** One T3 RPC whose answer is an object (or nothing). */
  private async rpc(method: string, payload: Record<string, unknown>, timeout = 20_000): Promise<Record<string, unknown>> {
    const answer = await this.open().call(method, payload, timeout);
    return answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  }

  // ----- a new thread -----------------------------------------------------------------------------

  /**
   * Creates a T3 thread (the one way anything starts): in the named project, the folder's project, or T3's "No project"
   * for a quick chat or a page question. Starts with the given text on the chosen agent (T3's defaults otherwise), in the
   * requested workspace (T3's root or a worktree it creates). Returns Mozel's id; the row appears when T3's list names it.
   * The title is the text's first line unless given. T3 generates a title only where `generateTitle` says so (never for
   * a test's thread).
   */
  async launch(options: T3LaunchOptions): Promise<string> {
    const socket = this.open();
    refuseLong(options.text);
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
    // A model Mozel names is used where the provider offers it (by id, alias, or a word of its id such as `haiku`).
    const named = pickModel(models.map((one) => ({ id: strOf(one['slug']), aliases: Array.isArray(one['aliases']) ? (one['aliases'] as unknown[]).map(String) : [] })), options.model ?? null);
    const own = projectDefault && projectDefault['instanceId'] === instanceId && typeof projectDefault['model'] === 'string' ? projectDefault['model'] : defaults && defaults['instanceId'] === instanceId && typeof defaults['model'] === 'string' ? defaults['model'] : null;
    const model = named ?? own ?? strOf(models.find((one) => one['isDefault'] === true)?.['slug'], strOf(models[0]?.['slug'], 'default'));
    // A requested effort goes as the provider's option for this model, where it has one (else the model's default).
    const effortId = options.effort ? this.effortIdOf(instanceId, model) : null;
    const modelOptions = effortId && options.effort ? [{ id: effortId, value: options.effort }] : [];
    const messageId = randomUUID();
    const attachments = await this.upload(socket, threadId, messageId, options.images ?? []);
    const runtimeMode = options.access ? MODE_OF_ACCESS[options.access] : strOf(this.settings['defaultRuntimeMode'], 'full-access');
    // (The first line of words: a message that is a paste alone begins with its fence.)
    const title = (options.title ?? options.text).split('\n').map((line) => line.trim()).find((line) => line !== '' && !line.startsWith('```'))?.slice(0, 80) || 'New thread';
    // No text yet (a page's own conversation opens before its first question): the thread stays idle until a message.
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
   * T3's "No project" (`projects.ensureScratch`), home of quick chats and page questions, created by T3 on first request
   * under its home. Unavailable when T3's home is inside a Git repository; T3 and the caller both say so.
   */
  async ensureScratch(): Promise<string> {
    if (this.scratchId && this.projects.has(this.scratchId)) return this.scratchId;
    const answer = await this.rpc('projects.ensureScratch', {});
    const id = strOf(answer['projectId']);
    if (id === '') throw new Error('T3 Code gave no “No project” for threads without a project');
    this.scratchId = id;
    return id;
  }

  /** Whether a thread is in T3's "No project" (a quick chat or a page question). */
  isScratch(threadId: string): boolean {
    const scratch = this.scratchProject();
    return scratch !== null && this.line(threadId)?.projectId === scratch.id;
  }

  /** T3's Make it a project: re-homes the thread into its own project under T3's `projects/` folder. Returns the project id. */
  async createFromThread(threadId: string): Promise<string> {
    const { id } = this.need(threadId);
    const answer = await this.rpc('projects.createFromThread', { threadId: id });
    return strOf(answer['projectId']);
  }

  /**
   * Imports a Claude Code or Codex session from this Mac as T3's own Import does (its welcome page: scan, create the
   * project if T3 has none, `agentSessions.import` for that project). T3 reads the files itself and imports the
   * project's recent sessions together, each a settled thread continuing the same session
   * (`import:<instance>:<session id>`). The requested one is restored to the list (unsettled, unarchived) and its Mozel id
   * returned. Mozel sends nothing of the session's content.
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
      // A T3 project for the folder, as T3's Import creates one (the folder must exist).
      const made = await this.rpc('projects.mutate', { type: 'project.create', commandId: randomUUID(), projectId: randomUUID(), title: path.basename(root) || root, workspaceRoot: root, createWorkspaceRootIfMissing: false, defaultModelSelection: null });
      projectId = strOf(made['id']);
      if (projectId === '') throw new Error('T3 Code made no project for the folder');
    }
    const answer = await this.rpc('agentSessions.import', { projectId, expectedWorkspaceRoot: root }, 180_000);
    const brought = typeof answer['importedCount'] === 'number' ? answer['importedCount'] : 0;
    const skipped = typeof answer['skippedCount'] === 'number' ? answer['skippedCount'] : 0;
    // The thread appears on T3's list a moment later.
    let id: string | null = null;
    for (let tries = 0; tries < 50 && id === null; tries += 1) {
      id = importedThreadOf(this.lines.keys(), session.sessionId);
      if (id === null) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (id === null) throw new Error(notTakenWords(session.at, skipped));
    const line = this.lines.get(id)!;
    const threadId = mozelThreadId(id);
    if (line.deleted) throw new Error('T3 Code took this session in before, and its thread was deleted there');
    // On T3's list again, as its own Import leaves it for the session the user opens (an unsettle needs its reason).
    const { socket } = this.need(threadId);
    if (line.archived) await this.command(socket, { type: 'thread.unarchive', threadId: id });
    if (line.settled !== null) await this.command(socket, { type: 'thread.unsettle', threadId: id, reason: 'user' });
    return { threadId, brought };
  }

  // ----- more thread actions -----------------------------------------------------------------------

  /** Adds or removes a T3 tag (a free string of at most 64 characters, no colour). */
  async tag(threadId: string, tag: string, tagged: boolean): Promise<void> {
    const { id, socket } = this.need(threadId);
    await this.command(socket, { type: 'thread.tag.set', threadId: id, tag: tag.trim().slice(0, 64), tagged });
  }

  /** T3's search over titles, branches and messages, in the named projects or all. Each hit comes with its line. */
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

  // ----- T3's lists and actions beyond a thread --------------------------------------------------

  /** Creates or updates a scheduled task in T3 (its Scheduled tasks page shows it at once). */
  async upsertScheduledTask(input: Record<string, unknown>): Promise<string> {
    const answer = await this.rpc('scheduledTasks.upsert', { commandId: randomUUID(), createdBy: 'user', creationSource: 'web', ...input });
    const task = (answer['task'] ?? answer) as Record<string, unknown>;
    return strOf(task['id']);
  }

  async pullChecks(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.checks', input, 30_000);
  }

  async pullDetail(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.detail', input, 30_000);
  }

  /** Ready, land, close and T3's other pull request actions (`source-control:write`). */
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

  /** Removes a worktree T3 created, on the user's press (`source-control:write`). */
  async removeWorktree(cwd: string, worktree: string): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('vcs.removeWorktree', { cwd, path: worktree }, 60_000);
  }

  /** T3's git button (commit, push, pull request) on the thread's checkout, so T3's thread shows the PR (`source-control:write`). */
  async stackedAction(input: { cwd: string; action: 'commit' | 'push' | 'create_pr' | 'commit_push' | 'commit_push_pr'; commitMessage?: string; filePaths?: readonly string[]; threadId?: string }): Promise<Record<string, unknown>> {
    this.needScope('source-control:write');
    const threadId = input.threadId ? (t3ThreadIdOf(input.threadId) ?? undefined) : undefined;
    const line = threadId ? this.lines.get(threadId) : undefined;
    return this.rpc('git.runStackedAction', { actionId: randomUUID(), cwd: input.cwd, action: input.action, ...(input.commitMessage ? { commitMessage: input.commitMessage } : {}), ...(input.filePaths && input.filePaths.length > 0 ? { filePaths: [...input.filePaths] } : {}), ...(threadId ? { threadId } : {}), ...(line ? { projectId: line.projectId } : {}) }, 300_000);
  }

  // ----- a thread's branch as T3 watches it (main/t3/branch.ts) -----

  /** A project T3 lists, by id (archived ones too, since a thread's row may still name one). */
  project(projectId: string): T3Project | null {
    return this.projects.get(projectId) ?? null;
  }

  /**
   * T3's git status of a checkout, as its clients follow it (`subscribeVcsStatus`: a snapshot, then the local or remote
   * half as each changes; `orchestration:read`). Each raw event goes to `onEvent` (shared/t3-pull.ts folds them).
   * `ended` settles when the stream ends (socket closed, T3 refused, `stop`).
   */
  vcsStatus(cwd: string, onEvent: (event: unknown) => void): { stop: () => void; ended: Promise<{ ok: boolean; error: string | null }> } {
    const socket = this.socket;
    if (!socket?.open) return { stop: () => undefined, ended: Promise.resolve({ ok: false, error: this.whyNot() ?? 'T3 Code is not connected' }) };
    const stream = socket.stream('subscribeVcsStatus', { cwd, includeRemote: true }, (values) => {
      for (const value of values) onEvent(value);
    });
    return { stop: stream.stop, ended: stream.ended.then((exit) => ({ ok: exit.ok, error: exit.ok ? null : exit.error })) };
  }

  /** A pull request's conversation as T3 reads it from the host: comments, reviews and line review threads. */
  async pullActivity(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.rpc('pullRequests.activity', input, 30_000);
  }

  /** Submits a review on the host through T3 (approve, request changes, comment; `source-control:write`). */
  async pullReview(input: Record<string, unknown>): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('pullRequests.submitReview', input, 60_000);
  }

  /** Updates a pull request's title or body on the host through T3 (`source-control:write`). */
  async pullUpdate(input: Record<string, unknown>): Promise<void> {
    this.needScope('source-control:write');
    await this.rpc('pullRequests.update', input, 60_000);
  }

  /** Stops following everything (on quit). */
  shutdown(): void {
    this.enabled = false;
    this.disconnect();
  }

  /** Whether any thread has a running run (the Mac is kept awake while agents work). */
  working(): boolean {
    return [...this.lines.values()].some((line) => runUnderWay(line));
  }
}

class ProtocolRefused extends Error {}

/** One file's section of a git patch (from its `diff --git` line to the next file's), or '' when absent. */
function fileSection(patch: string, file: string): string {
  const parts = patch.split(/^(?=diff --git )/m);
  const wanted = file.replace(/^\.\//, '');
  return parts.find((part) => part.startsWith('diff --git ') && (part.split('\n', 1)[0]!.endsWith(` b/${wanted}`) || part.split('\n', 1)[0]!.includes(` a/${wanted} `))) ?? '';
}

/** A string T3 sent, or the fallback. */
function strOf(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/** Image types a message may carry (PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES), and the maximum size read. */
const PICTURE_MAX_BYTES = 12 * 1024 * 1024;

/** A served image as the page draws it: the type from the response header, the bytes in base64. */
async function pictureOf(answer: Awaited<ReturnType<Fetch>>): Promise<{ mediaType: string; data: string } | null> {
  const mediaType = (answer.headers?.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!(PICTURE_TYPES as readonly string[]).includes(mediaType) || !answer.arrayBuffer) return null;
  const bytes = Buffer.from(await answer.arrayBuffer());
  return bytes.length > 0 && bytes.length <= PICTURE_MAX_BYTES ? { mediaType, data: bytes.toString('base64') } : null;
}
