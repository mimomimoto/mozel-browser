// What a driver is: the one part of Mozel that knows a provider's protocol. Everything above it
// (the engine, the page) sees only the events of shared/agent.ts.

import type { AgentAccess, AgentAnswer, AgentCapabilities, AgentCatalog, AgentDriverId, AgentEvent, AgentOption, OutputTail, Rewind } from '../../shared/agent.ts';

export interface AgentImage {
  /** Where the picture is kept (the profile's own folder for attachments). */
  path: string;
  mediaType: string;
  /** Its bytes in base64, for providers that take a picture inline. */
  data: string;
}

/** What a session of an agent is started with: what the user chose, and where the conversation stands. */
export interface DriverLaunch {
  model: string | null;
  effort: string | null;
  access: AgentAccess;
  plan: boolean;
  /** The provider's own name of the conversation to go on with; null starts a new one. */
  resume: string | null;
  /**
   * The conversation was taken back since the provider last heard of it: its handle on the last
   * turn that still counts (`keep`; null when none does) and on the first that does not
   * (`drop`). A driver uses the one its provider asks for.
   */
  rewind: Rewind | null;
  /** The user wants the provider's guess at their next message, where it makes one. */
  suggest: boolean;
  /** Which of the agent's own modes the conversation was last in, to be put into again; null where it has none. */
  mode: string | null;
  /** Where the agent may ask Mozel for a task to be started, with the token that lets it; null when it may not. */
  door: { url: string; token: string } | null;
  /** The program gives way to the browser (`startLineProcess`'s `gentle`). */
  gentle?: boolean;
  /** Folders outside the conversation's own that the agent may read without asking (what the user attached there). */
  readDirs?: string[];
  /** Folders the user gave it to work in besides its own. */
  dirs?: string[];
  /** It runs in its agent's own sandbox. */
  sandboxed?: boolean;
  /** What the agent is told besides its own instructions when its program starts (a resident's own words). */
  instructions?: string | null;
  /** The agent's other settings as the conversation last had them (a value chosen while no program ran among them): told again. */
  options?: AgentOption[];
}

export interface DriverStart {
  /** The program's file and the arguments the preset gives it. */
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  launch: DriverLaunch;
  emit: (event: AgentEvent) => void;
  /** What the provider itself offers became known (its answer to a handshake, a list it sent). */
  catalog: (catalog: AgentCatalog) => void;
  /** The program has gone; `said` is the end of its error output when it went by itself. */
  exited: (said: string | null) => void;
  now: () => number;
  /** Which conversation it is (a driver whose programs run in Mozel's keeper names it there; the others need not know). */
  thread?: { id: string; title: string; agent: string };
  /**
   * The plan's usage is asked only when the caller says so (`askUsageNow`), never by the driver's own rules
   * (main/agent/usage-rules.ts): a run in Mozel's keeper, whose rules are kept in Mozel, so that nothing is asked while
   * Mozel is closed.
   */
  usageByCaller?: boolean;
}

/**
 * A run of Mozel's keeper taken up again (docs/decisions/0012-agent-keeper.md, section 5): Mozel opened while the
 * program went on, and follows it from the last event its thread file holds.
 */
export interface DriverAdopt extends Pick<DriverStart, 'emit' | 'catalog' | 'exited' | 'now' | 'thread'> {
  run: string;
  /** The number of the last event the thread file holds. */
  after: number;
  launch: Pick<DriverLaunch, 'access' | 'effort' | 'model'>;
}

/**
 * What a session whose program runs in Mozel's keeper (main/agent/kept-driver.ts) says of its run: it outlives Mozel, so
 * the engine keeps where it stands in the thread file, takes no writer lock for it (the keeper's `run.json` is its
 * lock) and does not end it when Mozel quits.
 */
export interface KeptMark {
  readonly run: string;
  /** The number of the last event of the run given to `emit` (what the thread file holds once it is written). */
  n(): number;
  /** The thread file holds every event up to `n`. */
  saved(n: number): void;
  /** The conversation's title changed (the keeper names it in its notifications). */
  title(title: string): void;
  /** What comes now was told while Mozel was closed (the keeper told the user already): nothing is said of it again. */
  replaying(): boolean;
}

export interface DriverSession {
  /** A message of the user's. `steer`: into the turn that runs, when the provider can. */
  send(id: string, text: string, images: readonly AgentImage[], steer: boolean): void;
  interrupt(): void;
  answer(answer: AgentAnswer): void;
  /** A leave of this session the user took back: what the program is asked to forget (shared/approval-reach.ts). False when it cannot be asked. */
  forgetLeave?(updates: unknown[]): boolean;
  /** What the last answer told the program to remember (Claude Code's `updatedPermissions`), for the record of the leave. */
  lastSentPermissions?(): unknown[];
  /** The same, once the program has the answer (a program in Mozel's keeper says it with its reply). */
  sentPermissions?(): Promise<unknown[]>;
  /** The run in Mozel's keeper this session is; absent for a program that is Mozel's own child. */
  readonly kept?: KeptMark;
  /** Changes what the agent may do. False when that needs the program to be started again. */
  setAccess(access: AgentAccess, plan: boolean): boolean;
  /** Changes the model and effort. False when that needs the program to be started again. */
  setModel(model: string | null, effort: string | null): boolean;
  /** Puts the agent into one of its own modes, where it has modes. */
  setMode?(mode: string): void;
  /** What this agent can do beyond what its driver can for every agent, as its program said once it ran (ACP's handshake). */
  can?(): Partial<Pick<AgentCapabilities, 'steer'>>;
  /** Ends the program. `exited` is not called for an end that was asked for here. */
  stop(): void;
  /** The program's process while it runs (main/agent/behind.ts looks under it); null when none runs. */
  pid?(): number | null;
  /** Sets one of the agent's other settings (an `AgentOption`) to a value it offers. False when it cannot be told now. */
  setOption?(id: string, value: string | boolean): boolean;
  /** Makes the context shorter by the provider's own request, as a turn (Codex's `thread/compact/start`); where absent, `/compact` is a message. */
  compact?(id: string): void;
  /** Asks the agent to stop one helper agent (the call that started it) and go on without it. False when it cannot be asked. */
  stopHelper?(callId: string): boolean;
  /** Asks the agent to end one of the commands it reports running in the background. False when it cannot be asked. */
  stopTask?(taskId: string): boolean;
  /** The end of what such a command printed (escapes and all, as it was written); null when the agent named no output. */
  taskOutput?(taskId: string): Promise<OutputTail | null>;
  /**
   * Asks the program for the plan's usage again, as it reports it (the user opened the meter's detail; `press`: pressed it,
   * which may ask sooner). False when it was asked a moment ago or cannot be asked. The answer comes as a `usage` event.
   */
  askUsage?(press: boolean): boolean;
  /** Asks the program for the plan's usage at once, by no rule of the driver's own (`usageByCaller`). False when it cannot be asked (it refused the request, or has gone). */
  askUsageNow?(): boolean;
}

export interface AgentDriver {
  readonly id: AgentDriverId;
  readonly capabilities: AgentCapabilities;
  start(options: DriverStart): DriverSession;
  /** What the provider offers (models, commands), asked without a conversation where it can be. */
  catalog(options: { program: string; args: string[]; cwd: string; env: Record<string, string> }): Promise<AgentCatalog>;
  /** Takes up a run of Mozel's keeper that went on while Mozel was closed (only a driver whose programs run there). */
  adopt?(options: DriverAdopt): DriverSession;
}

export const EMPTY_CATALOG: AgentCatalog = { models: [], commands: [], modes: [], version: null };
