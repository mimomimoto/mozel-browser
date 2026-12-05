// A driver whose sessions are runs in Mozel's keeper (docs/decisions/0012-agent-keeper.md, "What changes in Mozel"):
// `KeptSession implements DriverSession`, so the engine keeps calling the same interface. The program, its pipes and
// the protocol's own driver (main/agent/claude-driver.ts) live in the keeper; this side numbers what comes back, drops
// what it has already, and keeps the few synchronous answers from facts it already has:
//
// - `setAccess`: false only for Full access in a program started without it; `setModel`: false only for another
//   effort (as the Claude driver answers them);
// - `stopHelper`: the helpers made stoppable by `tool-stoppable` events; `stopTask`: while the run lives;
// - `pid`: from the start's reply; `lastSentPermissions` comes back with the answer's reply (`sentPermissions`).
//
// The plan's usage is asked from here, by the Claude driver's own rules (main/agent/usage-rules.ts): at the handshake
// (the run's catalog) and when a run is taken up again, after a turn, when a window resets, on a press; each ask is
// `run.askUsage`, and the keeper's driver asks nothing by itself, so nothing is asked while Mozel is closed.
//
// Only Claude Code runs here; Codex and ACP conversations run as Mozel's own child processes.

import { randomUUID } from 'node:crypto';
import type { AgentAccess, AgentAnswer, OutputTail } from '../../shared/agent.ts';
import { USAGE_ASK_PROTOCOL } from '../../shared/keeper-wire.ts';
import type { AgentDriver, AgentImage, DriverAdopt, DriverSession, DriverStart, KeptMark } from './driver.ts';
import { KeeperError, type KeeperClient, type RunListener } from './keeper-client.ts';
import { UsageRules } from './usage-rules.ts';

/** What a turn is told when its run is not to be found again. */
export const KEEPER_STOPPED = 'Mozel’s keeper stopped: the agent’s program went with it';

/** "14:02": the hour and minute of a time, where Mozel is. */
const clock = (at: number): string => new Date(at).toTimeString().slice(0, 5);

export class KeptSession implements DriverSession {
  readonly kept: KeptMark;
  private n: number;
  private pidNow: number | null = null;
  private canNow: { steer?: boolean } = {};
  private stopped = false;
  private ended = false;
  /** Until the keeper's `caught-up`: what comes was told while Mozel was closed. */
  private replay = false;
  private replayed = 0;
  private refollowed = false;
  private readonly stoppable = new Set<string>();
  private launchedFull: boolean;
  private model: string | null;
  private effort: string | null;
  private permissions: Promise<unknown[]> = Promise.resolve([]);
  /** When the plan's usage is asked (as the Claude driver asks it of a program that is Mozel's child). */
  private readonly usage = new UsageRules(() => this.askUsageOfKeeper());
  /** The program refused to say it (an older Claude Code): it is not asked again. */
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
        // (Taken up again, the run is asked once it has caught up.)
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
        // A keeper that is going (Mozel was updated): the run begins in the next one.
        if (error instanceof KeeperError && error.code === 'retiring' && !this.retried) {
          this.retried = true;
          setTimeout(() => this.begin(start), 1_000).unref();
          return;
        }
        this.gone(error instanceof KeeperError && error.code !== 'closed' ? `Mozel’s keeper could not start the agent: ${error.message}` : KEEPER_STOPPED);
      });
  }

  /**
   * Finds its run in the keeper again (Mozel opened, or the connection went) and follows it from the last event it
   * holds. A run the keeper no longer has ends the turn as one cut off.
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
  /** Its turn was at work when it was found again. */
  private wasBusy = false;

  private event(n: number, event: Parameters<RunListener['event']>[2]): void {
    if (this.stopped || this.ended) return;
    if (n <= this.n) return; // had it already
    if (n !== this.n + 1) {
      // A gap: asked again from where it stands (what comes twice is dropped).
      if (!this.refollowed) {
        this.refollowed = true;
        void this.fire({ t: 'run.follow', run: this.run, after: this.n });
      }
      return;
    }
    this.n = n;
    if (this.replay) this.replayed += 1;
    // What was said while Mozel was closed is past: the ask once caught up says how the plan stands now.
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
    // One line in a conversation in which something happened while Mozel was closed.
    if ((this.replayed > 0 || this.wasBusy) && this.away !== null) this.options.emit({ type: 'notice', id: randomUUID(), level: 'info', text: `Mozel was closed from ${clock(this.away)} to ${clock(this.options.now())}: the agent went on.` });
    this.away = null;
    // Taken up again (Mozel opened, or found its keeper again): asked as at a handshake.
    if (this.handshaken) this.usage.handshake();
  }

  /** Its run is not to be found: the turn ends as one cut off. */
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
   * One ask of the plan's usage, through the keeper. Only to a keeper that takes it (a keeper of protocol 1 closes its
   * connection on a type it does not know, and asks by itself). A failed ask ends nothing: the run's own calls say
   * whether it is gone.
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

  /** A call whose answer nothing waits for. A run that is not there any more ends the session. */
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
    // Full access is only there in a program that was started with it.
    if (access === 'full' && !plan && !this.launchedFull) return false;
    void this.fire({ t: 'run.setAccess', run: this.run, access, plan });
    return true;
  }

  setModel(model: string | null, effort: string | null): boolean {
    // The effort is a setting of the start; the model can be switched in a running program.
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

  /** The run's ending, waited for (Quit and Stop Agents: the keeper has it before Mozel goes). */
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

/** The Claude driver, its programs run in the keeper. Its catalog is still asked by a program that is Mozel's own child. */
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
