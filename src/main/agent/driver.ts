// The driver interface: the only part of Mozel that knows a provider's protocol. The engine and the page
// above it see only the events of shared/agent.ts.

import type { AgentAccess, AgentAnswer, AgentCapabilities, AgentCatalog, AgentDriverId, AgentEvent, AgentOption, OutputTail, Rewind } from '../../shared/agent.ts';

export interface AgentImage {
  /** The file's path in the profile's attachments folder. */
  path: string;
  mediaType: string;
  /** Base64 bytes, for providers that take images inline. */
  data: string;
}

/** The settings a session starts with: the user's choices and the conversation's state. */
export interface DriverLaunch {
  model: string | null;
  effort: string | null;
  access: AgentAccess;
  plan: boolean;
  /** The provider's session id to resume; null starts a new session. */
  resume: string | null;
  /**
   * The conversation was rewound since the provider last saw it: its handle on the last turn that still counts
   * (`keep`; null when none does) and on the first that does not (`drop`). A driver uses whichever its provider needs.
   */
  rewind: Rewind | null;
  /** Ask the provider to suggest the user's next message, where it can. */
  suggest: boolean;
  /** The agent's own mode the conversation was last in, to restore; null where it has none. */
  mode: string | null;
  /** The door's URL and token through which the agent may ask Mozel to start a task; null when it may not. */
  door: { url: string; token: string } | null;
  /** Run at lower priority (`startLineProcess`'s `gentle`). */
  gentle?: boolean;
  /** Folders outside the conversation's own that the agent may read without asking (where the user's attachments are). */
  readDirs?: string[];
  /** Extra folders the user gave it to work in. */
  dirs?: string[];
  sandboxed?: boolean;
  /** Extra instructions given to the agent at start, besides its own. */
  instructions?: string | null;
  /** The agent's other settings as last set (including values chosen while no program ran), sent again at start. */
  options?: AgentOption[];
}

export interface DriverStart {
  /** The program's path and the preset's arguments. */
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  launch: DriverLaunch;
  emit: (event: AgentEvent) => void;
  /** The provider's offer became known (from its handshake or a list it sent). */
  catalog: (catalog: AgentCatalog) => void;
  /** The program exited; `said` is the tail of its stderr when it exited by itself. */
  exited: (said: string | null) => void;
  now: () => number;
  /** The conversation; drivers whose programs run in the keeper name it there. */
  thread?: { id: string; title: string; agent: string };
  /**
   * The plan's usage is asked only when the caller calls `askUsageNow`, never by main/agent/usage-rules.ts. Used for
   * keeper runs, whose rules live in Mozel, so nothing is asked while Mozel is closed.
   */
  usageByCaller?: boolean;
}

/** Resumes following a keeper run that went on while Mozel was closed, from the last event its thread file holds. */
export interface DriverAdopt extends Pick<DriverStart, 'emit' | 'catalog' | 'exited' | 'now' | 'thread'> {
  run: string;
  /** The number of the last event in the thread file. */
  after: number;
  launch: Pick<DriverLaunch, 'access' | 'effort' | 'model'>;
}

/**
 * State of a session whose program runs in the keeper (main/agent/kept-driver.ts). The run outlives Mozel, so the
 * engine records its position in the thread file, takes no writer lock (the keeper's `run.json` is the lock) and
 * does not end it when Mozel quits.
 */
export interface KeptMark {
  readonly run: string;
  /** The number of the last run event passed to `emit`. */
  n(): number;
  /** The thread file now holds every event up to `n`. */
  saved(n: number): void;
  /** The conversation's title changed (the keeper uses it in its notifications). */
  title(title: string): void;
  /** The events now arriving happened while Mozel was closed and the keeper already notified the user: do not notify again. */
  replaying(): boolean;
}

export interface DriverSession {
  /** Sends a user message. `steer`: into the running turn, when the provider supports it. */
  send(id: string, text: string, images: readonly AgentImage[], steer: boolean): void;
  interrupt(): void;
  answer(answer: AgentAnswer): void;
  /** The user revoked a permission granted in this session: asks the program to forget it (shared/approval-reach.ts). False when it cannot. */
  forgetLeave?(updates: unknown[]): boolean;
  /** The permissions the last answer told the program to remember (Claude Code's `updatedPermissions`). */
  lastSentPermissions?(): unknown[];
  /** The same, once the program has the answer (a keeper run reports it with its reply). */
  sentPermissions?(): Promise<unknown[]>;
  /** The keeper run behind this session; absent for a program that is Mozel's own child. */
  readonly kept?: KeptMark;
  /** Changes what the agent may do. False when that needs a restart of the program. */
  setAccess(access: AgentAccess, plan: boolean): boolean;
  /** Changes model and effort. False when that needs a restart of the program. */
  setModel(model: string | null, effort: string | null): boolean;
  setMode?(mode: string): void;
  /** Capabilities beyond the driver's defaults, as the program reported them (ACP's handshake). */
  can?(): Partial<Pick<AgentCapabilities, 'steer'>>;
  /** Ends the program. `exited` is not called for a stop asked here. */
  stop(): void;
  /** The program's pid while it runs (main/agent/behind.ts looks under it); null otherwise. */
  pid?(): number | null;
  /** Sets one of the agent's `AgentOption`s to an offered value. False when it cannot be set now. */
  setOption?(id: string, value: string | boolean): boolean;
  /** Compacts the context through the provider's own request, as a turn (Codex's `thread/compact/start`). Without it, `/compact` is sent as a message. */
  compact?(id: string): void;
  /** Asks the agent to stop one sub-agent (by the call that started it) and continue without it. False when it cannot. */
  stopHelper?(callId: string): boolean;
  /** Asks the agent to end one of its background commands. False when it cannot. */
  stopTask?(taskId: string): boolean;
  /** The tail of such a command's output, raw with escapes; null when the agent named no output. */
  taskOutput?(taskId: string): Promise<OutputTail | null>;
  /**
   * Asks the program for the plan's usage again (the user opened the meter's detail; `press`: pressed it, which may ask
   * sooner). False when it was asked a moment ago or cannot be asked. The answer arrives as a `usage` event.
   */
  askUsage?(press: boolean): boolean;
  /** Asks for the plan's usage at once, ignoring the driver's own timing (`usageByCaller`). False when refused or the program is gone. */
  askUsageNow?(): boolean;
}

export interface AgentDriver {
  readonly id: AgentDriverId;
  readonly capabilities: AgentCapabilities;
  start(options: DriverStart): DriverSession;
  /** The provider's models and commands, fetched without a conversation where possible. */
  catalog(options: { program: string; args: string[]; cwd: string; env: Record<string, string> }): Promise<AgentCatalog>;
  /** Resumes a keeper run that went on while Mozel was closed (only drivers whose programs run in the keeper). */
  adopt?(options: DriverAdopt): DriverSession;
}

export const EMPTY_CATALOG: AgentCatalog = { models: [], commands: [], modes: [], version: null };
