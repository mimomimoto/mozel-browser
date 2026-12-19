// A driver whose sessions are runs in Mozel's keeper. `KeptSession implements DriverSession`, so the engine calls the
// same interface. The program, its pipes and the protocol driver (main/agent/claude-driver.ts) live in the keeper. This
// side numbers incoming events, drops duplicates, and answers the few synchronous calls from facts it already has:
//
// - `setAccess`: false only for Full access in a program started without it; `setModel`: false only for another
//   effort (as the Claude driver answers them).
// - `stopHelper`: helpers made stoppable by `tool-stoppable` events; `stopTask`: while the run lives.
// - `pid`: from the start's reply; `lastSentPermissions`: from the answer's reply (`sentPermissions`).
//
// Plan usage is asked from here by the Claude driver's rules (main/agent/usage-rules.ts): at the handshake (the run's
// catalog), when a run is resumed, after a turn, when a window resets, and on a press. Each ask is `run.askUsage`; the
// keeper's driver asks nothing by itself, so nothing is asked while Mozel is closed.
//
// Only Claude Code runs here; Codex and ACP conversations run as Mozel's own child processes.

import { randomUUID } from 'node:crypto';
import type { AgentAccess, AgentAnswer, OutputTail } from '../../shared/agent.ts';
import { USAGE_ASK_PROTOCOL } from '../../shared/keeper-wire.ts';
import type { AgentDriver, AgentImage, DriverAdopt, DriverSession, DriverStart, KeptMark } from './driver.ts';
import { KeeperError, type KeeperClient, type RunListener } from './keeper-client.ts';
import { UsageRules } from './usage-rules.ts';

/** Shown to a turn whose run cannot be found again. */
const KEEPER_STOPPED = 'Mozel’s keeper stopped: the agent’s program went with it';

/** "14:02": the local hour and minute of a time. */
const clock = (at: number): string => new Date(at).toTimeString().slice(0, 5);

class KeptSession implements DriverSession {
  readonly kept: KeptMark;
  private n: number;
  private pidNow: number | null = null;
  private canNow: { steer?: boolean } = {};
  private stopped = false;
  private ended = false;
  /** True until the keeper's `caught-up`: events in this phase happened while Mozel was closed. */
  private replay = false;
  private replayed = 0;
  private refollowed = false;
  private readonly stoppable = new Set<string>();
  private launchedFull: boolean;
  private model: string | null;
  private effort: string | null;
  private permissions: Promise<unknown[]> = Promise.resolve([]);
  /** When plan usage is asked (the same rules the Claude driver uses for a program that is Mozel's child). */
  private readonly usage = new UsageRules(() => this.askUsageOfKeeper());
  /** The program refused the usage request (an older Claude Code): it is not asked again. */
  private usageRefused = false;
  /** The program's handshake was answered (the keeper sent the run's catalog). */
  private handshaken = false;

  private readonly client: KeeperClient;
  readonly run: string;
  private readonly options: Pick<DriverStart, 'emit' | 'catalog' | 'exited' | 'now' | 'thread'>;

  constructor(client: KeeperClient, run: string, options: Pick<DriverStart, 'emit' | 'catalog' | 'exited' | 'now' | 'thread'>, launch: { access: AgentAccess; model: string | null; effort: string | null }, after: number) {
    this.client = client;
    this.run = run;
    this.options = options;
    this.n = after;
    this.launchedFull = launch.access === 'full';
    this.model = launch.model;
    this.effort = launch.effort;
    this.kept = {
      run,
      n: () => this.n,
      saved: (n) => void this.fire({ t: 'ack', run, n }),
      title: (title) => void this.fire({ t: 'run.title', run, title }),
      replaying: () => this.replay,
    };
    const listener: RunListener = {
      event: (n, _at, event) => this.event(n, event),
      exited: (n, said) => this.exitedAt(n, said),
      catalog: (catalog) => {
        this.options.catalog(catalog);
        this.handshaken = true;
        // A resumed run is asked once it has caught up.
        if (!this.replay) this.usage.handshake();
      },
      facts: (can) => (this.canNow = can),
      caughtUp: () => this.caughtUp(),
      lost: () => {
        this.usage.rest();
        void this.attach();
      },
      detached: () => this.usage.stop(),
    };
    client.listen(run, listener);
  }

  /** Starts the run's program in the keeper. */
  begin(start: DriverStart): void {
    void this.client
      .call({ t: 'run.start', run: this.run, thread: start.thread?.id ?? '', driver: 'claude', program: start.program, args: start.args, cwd: start.cwd, env: start.env, launch: start.launch, title: start.thread?.title ?? '', agent: start.thread?.agent ?? '' })
      .then((data) => {
        const reply = data as { pid?: unknown; can?: unknown };
        this.pidNow = typeof reply.pid === 'number' ? reply.pid : null;
        if (reply.can && typeof reply.can === 'object') this.canNow = reply.can;
      })
      .catch((error: unknown) => {
        // The keeper is retiring (Mozel was updated): start the run in the next keeper.
        if (error instanceof KeeperError && error.code === 'retiring' && !this.retried) {
          this.retried = true;
          setTimeout(() => this.begin(start), 1_000).unref();
          return;
        }
        this.gone(error instanceof KeeperError && error.code !== 'closed' ? `Mozel’s keeper could not start the agent: ${error.message}` : KEEPER_STOPPED);
      });
  }

  /**
   * Finds its run in the keeper again (Mozel launched, or the connection was lost) and follows it from the last event it
   * holds. If the keeper no longer has the run, the turn ends as cut off.
   */
  async attach(): Promise<void> {
    if (this.stopped || this.ended) return;
    this.replay = true;
    this.replayed = 0;
    try {
      const { runs, mozelLeft } = await this.client.runs();
      const info = runs.find((one) => one.run === this.run);
      if (!info) return this.gone(KEEPER_STOPPED);
      this.pidNow = info.state === 'live' ? info.pid : null;
      this.canNow = info.can;
      if (info.state === 'live') this.client.restoreDoor(info.thread, info.door);
      this.away = mozelLeft !== null && mozelLeft < this.client.began ? mozelLeft : null;
      this.wasBusy = info.state === 'live' && info.busy;
      await this.client.call({ t: 'run.follow', run: this.run, after: this.n });
    } catch (error) {
      this.gone(error instanceof KeeperError && error.code === 'busy' ? error.message : KEEPER_STOPPED);
    }
  }
  private away: number | null = null;
  private retried = false;
  /** Its turn was at work when the run was found again. */
  private wasBusy = false;

  private event(n: number, event: Parameters<RunListener['event']>[2]): void {
    if (this.stopped || this.ended) return;
    if (n <= this.n) return; // already have it
    if (n !== this.n + 1) {
      // A gap: follow again from the last event held (duplicates are dropped).
      if (!this.refollowed) {
        this.refollowed = true;
        void this.fire({ t: 'run.follow', run: this.run, after: this.n });
      }
      return;
    }
    this.n = n;
    if (this.replay) this.replayed += 1;
    // Usage reported while Mozel was closed is stale: the ask after catching up gives the current state.
    else if (event.type === 'usage') this.usage.report(event.usage);
    else if (event.type === 'turn-ended') this.usage.turnEnded();
    if (event.type === 'tool-stoppable') {
      if (event.stoppable) this.stoppable.add(event.id);
      else this.stoppable.delete(event.id);
    }
    this.options.emit(event);
  }

  private exitedAt(n: number, said: string | null): void {
    if (n <= this.n && this.ended) return;
    this.n = Math.max(this.n, n);
    this.finish();
    if (!this.stopped) this.options.exited(said);
  }

  private caughtUp(): void {
    this.refollowed = false;
    if (!this.replay) return;
    this.replay = false;
    // A notice line in a conversation where something happened while Mozel was closed.
    if ((this.replayed > 0 || this.wasBusy) && this.away !== null) this.options.emit({ type: 'notice', id: randomUUID(), level: 'info', text: `Mozel was closed from ${clock(this.away)} to ${clock(this.options.now())}: the agent went on.` });
    this.away = null;
    // Resumed (Mozel launched, or reconnected to its keeper): ask as at a handshake.
    if (this.handshaken) this.usage.handshake();
  }

  /** Its run cannot be found: the turn ends as cut off. */
  private gone(said: string): void {
    if (this.stopped || this.ended) return;
    this.replay = false;
    this.finish();
    this.options.exited(said);
  }

  private finish(): void {
    this.ended = true;
    this.pidNow = null;
    this.stoppable.clear();
    this.usage.stop();
    this.client.forget(this.run);
  }

  /**
   * One plan usage ask through the keeper, only to a keeper that supports it (a protocol 1 keeper closes the connection
   * on an unknown message type, and asks by itself). A failed ask ends nothing: the run's own calls tell whether it is gone.
   */
  private askUsageOfKeeper(): boolean {
    if (!this.running || this.usageRefused || (this.client.keeperProtocol ?? 0) < USAGE_ASK_PROTOCOL) return false;
    this.client.call({ t: 'run.askUsage', run: this.run }).then(
      (data) => {
        if (data && typeof data === 'object' && (data as { ok?: unknown }).ok === false) {
          this.usageRefused = true;
          this.usage.stop();
        }
      },
      () => undefined,
    );
    return true;
  }

  /** A call whose answer nothing awaits. A run that no longer exists ends the session. */
  private fire(message: Parameters<KeeperClient['call']>[0]): Promise<unknown> {
    return this.client.call(message).catch((error: unknown) => {
      if (error instanceof KeeperError && (error.code === 'no-run' || error.code === 'ended')) this.gone(KEEPER_STOPPED);
      return null;
    });
  }

  private get running(): boolean {
    return !this.stopped && !this.ended;
  }

  send(id: string, text: string, images: readonly AgentImage[], steer: boolean): void {
    void this.fire({ t: 'run.send', run: this.run, id, text, images: images.map((image) => ({ path: image.path, mediaType: image.mediaType })), steer });
  }

  interrupt(): void {
    void this.fire({ t: 'run.interrupt', run: this.run });
  }

  answer(answer: AgentAnswer): void {
    this.permissions = this.fire({ t: 'run.answer', run: this.run, answer }).then((data) => {
      const sent = data && typeof data === 'object' ? (data as { permissions?: unknown }).permissions : undefined;
      return Array.isArray(sent) ? (sent as unknown[]) : [];
    });
  }

  sentPermissions(): Promise<unknown[]> {
    return this.permissions;
  }

  forgetLeave(updates: unknown[]): boolean {
    if (!this.running) return false;
    void this.fire({ t: 'run.forgetLeave', run: this.run, updates });
    return true;
  }

  setAccess(access: AgentAccess, plan: boolean): boolean {
    // Full access exists only in a program started with it.
    if (access === 'full' && !plan && !this.launchedFull) return false;
    void this.fire({ t: 'run.setAccess', run: this.run, access, plan });
    return true;
  }

  setModel(model: string | null, effort: string | null): boolean {
    // The effort is fixed at start; the model can be switched in a running program.
    if (effort !== this.effort) return false;
    if (model !== this.model) void this.fire({ t: 'run.setModel', run: this.run, model, effort });
    this.model = model;
    return true;
  }

  can(): { steer?: boolean } {
    return this.canNow;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    const was = this.ended;
    this.finish();
    if (!was) void this.client.call({ t: 'run.stop', run: this.run }).catch(() => undefined);
  }

  /** Stops the run and waits for its end (Quit and Stop Agents: the keeper records it before Mozel exits). */
  async stopAndWait(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    const was = this.ended;
    this.finish();
    if (!was) await this.client.call({ t: 'run.stop', run: this.run }).catch(() => undefined);
  }

  pid(): number | null {
    return this.pidNow;
  }

  askUsage(press: boolean): boolean {
    return this.usage.opened(press);
  }

  stopHelper(callId: string): boolean {
    if (!this.running || !this.stoppable.has(callId)) return false;
    void this.fire({ t: 'run.stopHelper', run: this.run, callId });
    return true;
  }

  stopTask(taskId: string): boolean {
    if (!this.running) return false;
    void this.fire({ t: 'run.stopTask', run: this.run, taskId });
    return true;
  }

  async taskOutput(taskId: string): Promise<OutputTail | null> {
    if (!this.running) return null;
    const data = await this.fire({ t: 'run.taskOutput', run: this.run, taskId });
    const tail = data && typeof data === 'object' ? (data as { tail?: unknown }).tail : null;
    return tail && typeof tail === 'object' && typeof (tail as OutputTail).text === 'string' ? { text: (tail as OutputTail).text.slice(0, 200_000), cut: (tail as OutputTail).cut === true } : null;
  }
}

/** The Claude driver with its programs run in the keeper. Its catalog is still fetched by a Mozel child process. */
export function keptDriver(client: KeeperClient, base: AgentDriver): AgentDriver {
  return {
    id: base.id,
    capabilities: base.capabilities,
    catalog: (options) => base.catalog(options),
    start(options: DriverStart): DriverSession {
      const session = new KeptSession(client, randomUUID(), options, options.launch, 0);
      session.begin(options);
      return session;
    },
    adopt(options: DriverAdopt): DriverSession {
      const session = new KeptSession(client, options.run, options, options.launch, options.after);
      void session.attach();
      return session;
    },
  };
}
