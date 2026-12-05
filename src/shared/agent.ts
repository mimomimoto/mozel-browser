// A conversation with a coding agent, as Mozel keeps and draws it (docs/decisions/0007-agent-ui.md).
//
// The agent itself is the user's own program (Claude Code, Codex, an ACP agent); a driver in the
// main process speaks that program's protocol and turns it into the events below. Everything
// after the driver is the same for every provider: one thread, its turns, what was said and done
// in them, what waits for the user. This file is that model without I/O: the types, the reducer
// that both the main process (which keeps the thread) and the page (which draws it) run over the
// same events, and the words for what a tool did.

import { commandPrintsSecrets, SECRET_OUTPUT_WITHHELD } from './secret-commands.ts';
import type { ApprovalReach, ReachOffer, ReachStop, ToolLeave } from './approval-reach.ts';

/** How Mozel talks to an agent program. */
export type AgentDriverId = 'claude' | 'codex' | 'acp';

/**
 * What an agent may do without asking. The four that T3 Code, Zeron and Paseo share; each driver
 * maps them to its provider's own (Claude's permission modes, Codex's approval policy and
 * sandbox, an ACP agent's requests answered by Mozel).
 */
export type AgentAccess = 'supervised' | 'accept-edits' | 'auto' | 'full';
export const AGENT_ACCESS: ReadonlyArray<{ id: AgentAccess; name: string; says: string }> = [
  { id: 'supervised', name: 'Ask first', says: 'Asks before it changes a file or runs a command' },
  { id: 'accept-edits', name: 'Edits freely', says: 'Changes files without asking; still asks before commands' },
  { id: 'auto', name: 'Auto', says: 'The agent’s own review lets routine things through and asks about the rest' },
  { id: 'full', name: 'Full access', says: 'Changes files and runs commands without asking' },
];

/**
 * The permissions chip and its picker, in T3 Code's words (its `runtimeModeConfig`); Mozel's four leaves are T3's four
 * modes. The conversation's field says them, and so does every other place that names a conversation's leave of an
 * agent host's (an Orca bot's): one vocabulary.
 */
export const PERMISSION_WORDS: Record<AgentAccess, { name: string; says: string }> = {
  supervised: { name: 'Supervised', says: 'Ask before commands and file changes.' },
  'accept-edits': { name: 'Auto-accept edits', says: 'Auto-approve edits, ask before other actions.' },
  auto: { name: 'Auto', says: 'Supported providers approve routine actions; others still ask.' },
  full: { name: 'Full access', says: 'Allow commands and edits without prompts.' },
};

/**
 * How much of an agent's work a conversation shows between the things it says: every call folded into its line; only
 * what failed, waits or still runs; none of it; or none of it and none of what it said on the way, only its last answer.
 * What asks the user and what went wrong is always shown. A conversation shows `all` (Settings offers no other); the
 * other ways stay for `blocksShown`, which knows them.
 */
export type AgentWork = 'all' | 'failed' | 'hidden' | 'last';

/**
 * A conversation that is to go on from an earlier point: the provider's handle on the last turn
 * that still counts (`keep`; null when none does) and on the first that does not (`drop`).
 * `fork`: as a conversation of its own, the one it was taken from staying as it is (a branch).
 */
export interface Rewind {
  keep: string | null;
  drop: string | null;
  fork?: boolean;
}

/** Where a thread stands, for its mark and for who may type what. */
export type AgentStatus = 'idle' | 'starting' | 'working' | 'waiting' | 'failed';

/** The kinds of thing an agent does, by which a call gets its shape and its words. */
export type ToolKind = 'read' | 'edit' | 'command' | 'search' | 'fetch' | 'web' | 'agent' | 'todo' | 'question' | 'plan' | 'mcp' | 'other';

export interface TextEntry {
  kind: 'text';
  id: string;
  turn: string;
  text: string;
  streaming: boolean;
  /** The call of a sub-agent this was said inside of; null for the agent itself. */
  parent: string | null;
}
export interface ThinkingEntry {
  kind: 'thinking';
  id: string;
  turn: string;
  text: string;
  streaming: boolean;
  parent: string | null;
  /** When it began, and how long it went on once it ended (ms): "Thought for 12s". Absent in older records. */
  at?: number;
  took?: number;
}
export interface UserEntry {
  kind: 'user';
  id: string;
  turn: string;
  text: string;
  /** Pictures sent with it (kept as files in the profile; the names are the files'). */
  images: string[];
  at: number;
  /**
   * Said by Mozel, not typed by the user: for the conversation's goal (`/goal`), or to report what the tasks it started
   * did. Drawn as a quiet line of its own. `parent`: words of the agent that started this conversation's task;
   * `teammate`: words of another child of the same lead (team talk). Both are an agent's, never the user's. `behind`:
   * work the agent's own program ran behind ended (a helper, a command in the background) and the program told its agent
   * so, beginning a turn by itself or into the one that ran (`behindWords`; Claude Code 2.1.319).
   */
  origin?: 'goal' | 'report' | 'review' | 'resume' | 'beat' | 'compact' | 'parent' | 'teammate' | 'behind' | 'made';
  /** For `parent` and `teammate`: the conversation whose agent said it. */
  from?: string;
  /**
   * Who wrote it where it was not the user at this keyboard, as T3 Code's client reads it: another agent (T3's
   * `createdBy: agent`), an automation (a scheduled task), or T3 Code itself (`creationSource: server`). Drawn as a
   * heading over the message.
   */
  sender?: 'agent' | 'automation' | 't3code';
  /** Sent into a turn at work (T3's `inputIntent` steer): a "Steer" mark over the message. */
  steer?: true;
}

/**
 * A goal the conversation works towards over turns (Mozel's own `/goal`, for every agent): after each turn that does
 * not end with the agent's word that it is met, Mozel asks it to go on, up to `GOAL_TURNS_MAX` turns. Stopped, it is
 * paused; it can be resumed or cleared.
 */
export interface AgentGoal {
  text: string;
  state: 'working' | 'paused' | 'met';
  /** The turns begun for it. */
  turns: number;
  /** Why it was paused, in a few words; empty otherwise. */
  why: string;
  since: number;
}
export const GOAL_TURNS_MAX = 20;
export const GOAL_TEXT_MAX = 2000;
/** The line an agent ends its answer with when the goal is met. */
export const GOAL_MET = 'Goal met';

/** What Mozel says to the agent for a goal: the first time, with how to say it is met; then, to go on. The goal stands last. */
export function goalPrompt(goal: string, first: boolean): string {
  const how = `When it is met, end your answer with a line that says only: ${GOAL_MET}.`;
  return first ? `Work towards this goal over as many turns as it takes. ${how}\n\nThe goal:\n${goal}` : `Go on towards the goal. ${how}\n\nThe goal:\n${goal}`;
}

/** Whether an answer ends with the agent's word that the goal is met (its last line, in any emphasis). */
export function goalMet(answer: string): boolean {
  const last = answer.trim().split('\n').at(-1)?.trim() ?? '';
  return /^[*_`]*goal met[.!]?[*_`]*$/i.test(last);
}
export interface ToolEntry {
  kind: 'tool';
  id: string;
  turn: string;
  /** The provider's own name for the tool (`Bash`, `apply_patch`, an MCP tool's). */
  name: string;
  tool: ToolKind;
  /** What it does, in a few words: a file's name, a command, a query. */
  title: string;
  /** More of the same, for the opened row: the whole command, the path, the question. */
  detail: string;
  status: 'running' | 'done' | 'failed' | 'denied';
  /** What came back, cut to a size the page can hold. */
  output: string;
  /** What it changed in a file, as a unified diff; '' when it changed none. */
  diff: string;
  /** The file a read or an edit was about, for "open it". */
  path: string | null;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  parent: string | null;
  /** A helper agent its agent said can be stopped alone (Claude Code's task of a sub-agent): while it runs. */
  stoppable?: boolean;
  /**
   * What the call names that Agent setup counts: the sub-agent's type a Task or Agent call starts, the skill a
   * Skill call loads. Absent where the call names none, and in records kept before it was kept.
   */
  uses?: string;
  /** The receipt under the call: it was allowed beyond once (by the user's slider, or by a rule Mozel keeps), and where that is kept. */
  leave?: ToolLeave;
}
export interface NoticeEntry {
  kind: 'notice';
  id: string;
  turn: string;
  level: 'info' | 'warn' | 'error';
  text: string;
  /** Drawn as one thin rule with the words on it (T3's system divider: "Run interrupted · Stopped by user"), not a box. */
  divider?: true;
}
export type Entry = UserEntry | TextEntry | ThinkingEntry | ToolEntry | NoticeEntry;

export interface AgentTurn {
  id: string;
  startedAt: number;
  endedAt: number | null;
  status: 'running' | 'completed' | 'interrupted' | 'failed';
  error: string | null;
  /** Tokens in and out as the provider reports them, and what the provider says it cost. */
  usage: { input: number; output: number; cached: number } | null;
  cost: number | null;
  /** The workspace before and after the turn, as checkpoint refs; null where there is no repository. */
  before: string | null;
  after: string | null;
  /** How many files the turn changed (from its two checkpoints); null when not known. */
  files: number | null;
  /** The provider's own handle on the end of this turn, for taking the conversation back to it. */
  anchor: string | null;
  /** Cut off because Mozel closed while it ran (not stopped by the user): it can be gone on with. */
  closed?: boolean;
  /**
   * Its program ended while it ran: it went by itself, or Mozel ended it when a stop did not take. What a call of it
   * was doing then is not known (shared/cut-turn.ts says so to the agent with the next message).
   */
  cut?: boolean;
  /** The model it ran on (the one chosen, else the one the agent said it runs); absent when nobody said. */
  model?: string;
}

export interface PermissionChoice {
  id: 'allow' | 'allow-session' | 'deny';
  label: string;
  /**
   * The agent's own option this stands for (the Agent Client Protocol's `optionId`), where it offers its own: the
   * one answered with, so that two of one kind (a plan's ways to go on) are never taken for each other.
   */
  option?: string;
  /** What the host warns of this answer, in its words (T3 Code's `option.warning`): shown with the press. */
  warning?: string;
}
export interface AgentQuestion {
  id: string;
  header: string;
  question: string;
  options: Array<{ label: string; description: string; /** What the option would make, as the host previews it (T3's `preview`, Markdown). */ preview?: string }>;
  multi: boolean;
  /** Whether words of the user's own are taken as the answer (T3's `allowCustomAnswer`); absent means yes. */
  custom?: boolean;
  /** The words the agent proposes as the answer, in the field to change (T3's `initialAnswer`). */
  initial?: string;
  /** It may be left unanswered (T3's `required: false`, a question without options): an empty answer is one. */
  optional?: boolean;
}
export type AgentRequest =
  | {
      id: string;
      kind: 'permission';
      entry: string | null;
      tool: ToolKind;
      name: string;
      title: string;
      detail: string;
      diff: string;
      choices: PermissionChoice[];
      at: number;
      /** Why, in the agent's own words, where it said (Claude Code's `description` of a command, Codex's `reason`). */
      reason?: string;
      /** What the agent proposes to remember, in Mozel's words (its translator puts it here); absent when it proposed nothing. */
      offer?: ReachOffer;
      /** The slider of the card (the engine works it out from the offer, Mozel's own list and the settings files); absent: Allow and Deny alone. */
      reach?: ApprovalReach;
      /** A sign-in page the agent asks the user to open (Orca's URL request): opened in a tab with the press that allows it. */
      page?: string;
      /** Why it asks although the conversation has full access, in the host's words (T3's `fullAccessOverride`). */
      why?: string;
      /** Why it can no longer be answered here, in the host's words (T3's `not_resumable`): its presses are off. */
      stale?: string;
    }
  | {
      id: string;
      kind: 'question';
      entry: string | null;
      questions: AgentQuestion[];
      at: number;
      /** The questions may be put away unanswered (T3's `thread.user-input.dismiss`, where the request takes a message instead). */
      dismissible?: boolean;
    }
  | { id: string; kind: 'plan'; entry: string | null; plan: string; at: number; /** The agent's own ways to go on, in its words, where it names them (ACP). */ choices?: PermissionChoice[] }
  /**
   * A value the agent asks the user for through its host (T3 Code's `secret_request`): what it is,
   * why, the page where the user gets it (http or https only), and its fields. The value itself never is here: it goes
   * from the card to main over a channel of its own (`t3:secret-answer`) and from there to the host's answer alone.
   */
  | { id: string; kind: 'secret'; entry: null; label: string; reason: string; page: string | null; pageShown: string | null; fields: SecretField[]; /** The value goes to a file the agent's commands can read (T3's `delivery: file`). */ file: boolean; at: number }
  /** The agent asks to link another of the user's machines to this host (T3 Code's `link_request`). */
  | { id: string; kind: 'link'; entry: null; target: string; reason: string; access: string | null; /** The host lets Mozel answer it (T3's `access:write` scope); else it is answered in the host. */ answerable: boolean; at: number }
  /** A report the agent would send to its host's makers, shown for approval (T3 Code's `feedback_request`). */
  | { id: string; kind: 'feedback'; entry: null; fields: Array<{ label: string; value: string }>; outline: FeedbackOutline | null; conversation: FeedbackOutline | null; hint: string; at: number }
  /**
   * A card a host's agent leaves for the user to act on (Orca's bots' offer cards): a new bot it
   * proposes, an import, an account to connect. It stands under the line that says it; it does not hold the field.
   */
  | { id: string; kind: 'proposal'; entry: string | null; proposal: HostProposal; at: number };

/** What a host's card proposes, in words the card draws (shared/orca-cards.ts makes it of Orca's). */
export interface HostProposal {
  of: 'bot' | 'import' | 'connect';
  /** Who proposes it (a bot's name). */
  from: string;
  /** The card's heading: the proposed bot's name, the import's, the account. */
  title: string;
  /** What it is for (a bot's purpose), or where an import comes from. */
  says: string;
  /** Further lines: what the bot watches, does, reports, the schedules it would run. */
  lines: string[];
  /** The workspaces a proposed bot would take over. */
  takesOver: string[];
  /** A new bot's name, which may be changed before it is made; null where nothing is named. */
  name: string | null;
  /** Why the main press waits (a bot of that name exists already), else ''. */
  blocked: string;
  /** An import's parts, by group in its words; the `choosable` ones may be left out (`index` names them in the answer). */
  items: Array<{ index: number; group: string; what: string; to: string; why: string; choosable: boolean }>;
  /** The main press's words; null where the act is the host's alone (`hostOnly` says why). */
  act: string | null;
  hostOnly: string;
}

/** One input of a secret card: `secret` ones are masked (with a Show press). `key` is the host's field name, '' for a single value. */
export interface SecretField {
  key: string;
  label: string;
  placeholder: string;
  secret: boolean;
}
/** What a feedback report's trace holds, in a line, and its entries (with the message text where it is included). */
export interface FeedbackOutline {
  summary: string;
  lines: Array<{ line: string; text?: string }>;
}
/** The request kinds a host draws as cards of their own, answered by their own presses, not by the field. */
export const HOST_CARD_KINDS: ReadonlySet<AgentRequest['kind']> = new Set(['secret', 'link', 'feedback', 'proposal']);

/** The user's answer to a request. */
export interface AgentAnswer {
  requestId: string;
  /** A permission: which choice. A plan: 'allow' builds it, 'deny' keeps planning. */
  choice?: PermissionChoice['id'];
  /** A permission allowed by the slider: how far ('once' or absent: this call alone; 'allow-session' as a choice means 'conversation'). */
  reach?: ReachStop;
  /** With a refusal: what to do instead. The agent reads it as the tool's result. */
  text?: string;
  /** A question: the labels chosen (or the words typed), by question id. */
  answers?: Record<string, string[]>;
  /** A plan that is approved: what the agent may do from here on. */
  access?: AgentAccess;
  /** The agent's own option that was chosen (`PermissionChoice.option`). */
  option?: string;
  /** A plan that is approved as the user edited it (its document): the plan the agent is given back. */
  plan?: string;
  /** A proposed bot made under another name than the one proposed (the card's field). */
  name?: string;
  /** An import's parts left out (their `index`). */
  leaveOut?: number[];
}

export interface AgentTodo {
  text: string;
  status: 'pending' | 'active' | 'done';
}
export interface QueuedMessage {
  id: string;
  text: string;
  images: string[];
  /** Held until this time (epoch ms): a message that waits for a usage limit to end, not for a turn. */
  after?: number;
  /** Said by another agent (its lead, or a teammate): it waits its turn as the user's words do, and keeps who said it. */
  origin?: 'parent' | 'teammate';
  from?: string;
}
/** The provider has said that the account's usage limit is reached; `until` is when it resets (epoch ms), where it said so. */
export interface UsageLimit {
  until: number | null;
}
/** A message is held for a week at most: a limit that resets later than that is not one to wait out here. */
export const HOLD_MAX_MS = 8 * 24 * 60 * 60 * 1000;

export interface AgentThread {
  id: string;
  presetId: string;
  driver: AgentDriverId;
  cwd: string;
  title: string;
  /** The provider's own name for the conversation: what resumes it. */
  sessionRef: string | null;
  /**
   * The conversation was taken back and the provider has not been told yet (it is told when its
   * program is next started): `keep` is the provider's handle on the last turn that still
   * counts, `drop` the one on the first that does not. Which of the two a provider needs is its
   * driver's affair. Null once a session has taken it up.
   */
  rewind: Rewind | null;
  /** The model and effort the user chose; null leaves the provider's default. */
  model: string | null;
  effort: string | null;
  /** The model the provider says it is running. */
  runningModel: string | null;
  access: AgentAccess;
  plan: boolean;
  status: AgentStatus;
  /** Why it failed, or what the provider last said of itself (a retry, a limit). */
  statusText: string;
  entries: Entry[];
  turns: AgentTurn[];
  requests: AgentRequest[];
  queue: QueuedMessage[];
  todos: AgentTodo[];
  /** The context in use, as far as the provider tells: tokens of the last request, and its window. */
  context: { used: number; window: number } | null;
  /**
   * The addresses on this machine that its commands printed (a server it started says where it
   * listens), the newest first: what the pane's bar offers to open beside the conversation.
   */
  served: string[];
  /** Something happened in it that the user has not looked at (a finished turn, a request). */
  unseen: boolean;
  /** What stands in the composer and is not sent yet. Kept with the thread; no event carries it. */
  draft: string;
  /** Words put aside from the field while something else is said: they come back after the next message. Kept like the draft. */
  stash: string;
  /** What the provider thinks the user may say next, after its last turn; null when it offered nothing, or once a message was sent. */
  suggestion: string | null;
  /** The account's usage limit is reached, as the provider last said; null when it is not (or was never said). */
  limit: UsageLimit | null;
  /** Which of its own modes the agent is in, where it has modes; null where it has none. */
  mode: string | null;
  /**
   * The agent's settings beyond its model, how hard it thinks and its mode, as it last said them (Fast mode, an agent
   * persona): drawn under the field from their own description. A value chosen while no program ran stands here until
   * the next program is told it.
   */
  options: AgentOption[];
  /**
   * Put to sleep until this time (epoch ms): its mark does not call, nothing is said of it, and it
   * does not count among what waits. It wakes when the time has come, when the user wakes it, and
   * when the user says something in it. Null when it is awake.
   */
  snooze: number | null;
  /**
   * Settled at this time (epoch ms): its work is done. It has no tab any more and its program
   * has ended; what was said, its checkpoints and its task's worktree are kept, and it stands on
   * its project's shelf until it is brought back. Null for a conversation among the tabs.
   */
  settled: number | null;
  /** What it works towards over turns (`/goal`), or null. */
  goal: AgentGoal | null;
  /**
   * Who what was said here comes from, when it goes with the next message to an agent that does not know it (the
   * conversation was handed to another agent, or branched or taken back into a new session): `handoffContext`. Null
   * when the agent knows it.
   */
  handoff: string | null;
  /** Tokens it may use in all (in and out, as its agent reports them); at that, it begins no new turn. Null: no limit. */
  tokenLimit?: number | null;
  /**
   * Folders it may work in besides its own: each agent is told of them its own way (Claude Code's
   * `--add-dir`, Codex's writable roots, an ACP agent's `additionalDirectories`). Absent or empty: its own folder only.
   */
  dirs?: string[];
  /**
   * It runs in a sandbox, each agent's own: Claude Code's (Seatbelt on macOS: writes to its folders
   * only, the network through its allowlist, every other site asked for), Codex's workspace-write without network. An
   * ACP agent has none Mozel can turn on (it is said). Absent: as its access says.
   */
  sandboxed?: boolean;
  /** The model it plans with (while plan mode is on); null or absent: the same as it builds with. */
  planModel?: string | null;
  /**
   * A resident (Monocode's Monos, in Mozel's way): a conversation kept for good. Its soul (the user's standing words)
   * goes to every session it has; its session begins anew when the context fills (RESIDENT_ROTATE_AT), with the newest
   * of what was said; it never settles by itself, and its tasks may be in any project open in Mozel. Null: ordinary.
   */
  resident: { soul: string } | null;
  createdAt: number;
  updatedAt: number;
}

/** What a driver can do, so that the page offers only that. */
export interface AgentCapabilities {
  /** Words can be sent into a running turn. */
  steer: boolean;
  /** What sending into a running turn does, in words for Send Now (absent: the agent takes it up at its next step). */
  steerSays?: string;
  images: boolean;
  /** Where `images` is false, why, in words for a picture dropped or pasted (absent: the host does not pass them on). */
  noImages?: string;
  /** The conversation can be taken back to the end of an earlier turn. */
  rewind: boolean;
  plan: boolean;
  access: AgentAccess[];
  /** A refusal can carry words the agent reads as the reason. Where it cannot, the words are sent as a message after it. */
  refusalWords: boolean;
  /** A conversation can be branched: a new one that knows what was said up to a point, the first one staying as it is. */
  fork: boolean;
  /** What Return does while a run works: after it ('queue', Mozel's own) or into it ('steer', T3 Code's default). Absent: queue. */
  followUp?: 'queue' | 'steer';
  /** The longest message the agent takes, in characters, where its program says (T3 Code: 120,000). */
  limit?: number;
  /** The next message may begin a fresh session of the agent's (T3's `freshContext`): `/clear` arms it instead of clearing at once. */
  fresh?: 'next';
}

export interface AgentModel {
  id: string;
  name: string;
  says: string;
  efforts: string[];
}
export interface AgentCommand {
  name: string;
  says: string;
  hint: string;
}
/** A skill of the agent's, named with `$` at the start of a message (T3 Code's `$deploy`): its name, what it says of itself, where it is from. */
export interface AgentSkill {
  name: string;
  says: string;
  /** Where it lives, in the agent's own word (project, user, …); '' where unsaid. */
  scope: string;
}
/** A way of working that is the agent's own (the Agent Client Protocol's "session mode"): its id, its name, what it says of itself. */
export interface AgentMode {
  id: string;
  name: string;
  says: string;
}
/** What a provider offers, asked of the program itself where it can say. */
export interface AgentCatalog {
  models: AgentModel[];
  commands: AgentCommand[];
  /** The agent's skills, where its program lists them (T3 Code's providers do). */
  skills?: AgentSkill[];
  /** The agent's own ways of working, where it has any and says so (in a session, not before one). */
  modes: AgentMode[];
  version: string | null;
  /**
   * How the agent can make a session of its own from another (ACP's `session/fork`): from any message of it ("message":
   * Claude's adapter, through its vendor field), from its end only ("latest"), or not at all (null, or left out). What
   * lets a conversation be taken back and branched in the agent's own memory where its driver cannot otherwise.
   */
  forks?: 'message' | 'latest' | null;
  /**
   * The provider these models are of, where a host runs several for one conversation (T3 Code's provider instances):
   * its mark and name for the model's chip. `pending`: picked in Mozel and not yet taken by the host (T3 takes another
   * provider with the next message).
   */
  provider?: { instanceId: string; name: string; mark: string; pending: boolean };
  /** The names of the host's other providers' models, by id: a turn run before the conversation moved keeps its model's name. */
  names?: Record<string, string>;
}
/** Another provider a conversation can move to, with its models (T3 Code's handoff to another provider instance). */
export interface AgentProviderChoice {
  instanceId: string;
  name: string;
  /** Its mark's id (T3's driver kind: `claudeAgent`, `codex`, ...). */
  mark: string;
  models: AgentModel[];
}
/**
 * What the model's chip offers beyond its own provider: the other providers the host lets the conversation move to, or,
 * where it lets none, why (in the host's words); both empty where the question does not arise (Mozel's own engine).
 */
export interface AgentProviderChoices {
  offered: AgentProviderChoice[];
  why: string | null;
}
/**
 * What is said to an agent whose plan is a turn of its own (Codex) when the plan is approved: the
 * words Codex's own terminal sends at that point. They stand in the conversation as the user's.
 */
export const PLAN_GO = 'Implement the plan.';

/** What the agent is told to build when the user edited its plan as a document before approving it. */
export function editedPlanWords(plan: string): string {
  return `The user edited your plan before approving it. Build this version; it supersedes the one you proposed:\n\n${plan.trim()}`;
}
/** A mode of the agent's own that plans and does not build: Mozel's "Plan" is that mode, where an agent has one. */
export const isPlanMode = (id: string): boolean => /(^|[^a-z])plan([^a-z]|$)/i.test(id);

// ----- events ---------------------------------------------------------------------------------

/**
 * What happens to a thread. Drivers make most of these from their provider's frames; the engine
 * adds the ones about the user (a message sent, a queue changed, a turn's checkpoints). The
 * reducer below is the only thing that changes a thread.
 */
export type AgentEvent =
  | { type: 'session'; sessionRef: string | null; model: string | null }
  /** The provider no longer has the conversation: the next start begins a new one. */
  | { type: 'session-lost' }
  | { type: 'status'; status: AgentStatus; text?: string }
  | { type: 'user'; id: string; text: string; images: string[]; at: number; origin?: 'goal' | 'report' | 'review' | 'resume' | 'beat' | 'compact' | 'parent' | 'teammate' | 'behind' | 'made'; from?: string; sender?: 'agent' | 'automation' | 't3code'; steer?: true }
  | { type: 'turn-started'; turn: string; at: number; before: string | null }
  | { type: 'text'; id: string; text: string; append: boolean; done: boolean; parent: string | null }
  | { type: 'thinking'; id: string; text: string; append: boolean; done: boolean; parent: string | null }
  | { type: 'tool'; id: string; name: string; tool: ToolKind; title: string; detail: string; path: string | null; parent: string | null; at: number; uses?: string }
  | { type: 'tool-output'; id: string; text: string }
  /** A helper agent's call can be stopped alone now (its agent named it as a task), or no longer. */
  | { type: 'tool-stoppable'; id: string; stoppable: boolean }
  /** The call was allowed beyond once (or by a rule Mozel keeps), or that leave was taken back: its receipt. */
  | { type: 'leave'; id: string; leave: ToolLeave }
  | { type: 'tool-done'; id: string; status: 'done' | 'failed' | 'denied'; output: string | null; diff: string | null; exitCode: number | null; at: number }
  | { type: 'request'; request: AgentRequest }
  | { type: 'request-gone'; id: string }
  | { type: 'todos'; todos: AgentTodo[] }
  | { type: 'notice'; id: string; level: 'info' | 'warn' | 'error'; text: string; divider?: true }
  | { type: 'context'; used: number; window: number }
  | { type: 'resident'; soul: string | null }
  | { type: 'anchor'; anchor: string }
  | { type: 'turn-ended'; status: 'completed' | 'interrupted' | 'failed'; error: string | null; usage: AgentTurn['usage']; cost: number | null; at: number; cut?: boolean }
  | { type: 'checkpoint'; turn: string; after: string | null; files: number | null }
  | { type: 'settings'; model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; title?: string; tokenLimit?: number | null; planModel?: string | null; dirs?: string[]; sandboxed?: boolean }
  | { type: 'queue'; queue: QueuedMessage[] }
  /** What the user may want to say next, as the provider guesses it; null takes it away. */
  | { type: 'suggestion'; text: string | null }
  /** The usage limit is reached (with the time it resets, where known), or is not any more (null). */
  | { type: 'limit'; limit: UsageLimit | null }
  /** The plan's usage, as the program reports it: the account's, not the conversation's (main keeps it apart). */
  | { type: 'usage'; usage: UsageReport }
  /** The commands the agent runs in the background, as it reports them (all of them each time; main keeps them apart). */
  | { type: 'background'; tasks: AgentBackgroundTask[] }
  /** Which of its own modes the agent is in, as it says (or as the user chose while no program ran). */
  | { type: 'mode'; mode: string | null }
  /** The agent's other settings, as it says them (or with a value the user chose while no program ran). */
  | { type: 'options'; options: AgentOption[] }
  /** The conversation is put to sleep until a time, or woken (null). */
  | { type: 'snooze'; until: number | null }
  /** The conversation is settled at a time, or brought back (null). */
  | { type: 'settled'; at: number | null }
  /** Its goal is set, changes (a turn more, paused, met), or is cleared (null). */
  | { type: 'goal'; goal: AgentGoal | null }
  /** Handed to another agent: its preset and driver, the leave and plan it keeps; its model is the new agent's own. */
  | { type: 'handed'; presetId: string; driver: AgentDriverId; access: AgentAccess; plan: boolean; from: string }
  /** Its folder moved (a quick chat made a project): it works there from its next session on. */
  | { type: 'moved'; cwd: string }
  /** What was said here goes with the next message (from whom), or went with it (null). */
  | { type: 'handoff'; from: string | null }
  | { type: 'rewound'; turn: string; rewind: Rewind }
  | { type: 'seen' }
  /** Marked unread by the user: its row calls again until it is opened. */
  | { type: 'unseen' };

/** What one entry may hold: an agent can print megabytes, and a thread is kept in memory and on disk. */
export const OUTPUT_MAX = 24_000;
/** A guess at the user's next message is a sentence, not a page. */
export const SUGGESTION_MAX = 600;
export const TEXT_MAX = 400_000;
export const DIFF_MAX = 120_000;

function clip(text: string, max: number): string {
  // The end of an output is where a command says how it went: keep it, and say what is missing.
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.25);
  return `${text.slice(0, head)}\n… ${text.length - max} characters left out …\n${text.slice(text.length - (max - head))}`;
}

export function newThread(init: Pick<AgentThread, 'id' | 'presetId' | 'driver' | 'cwd' | 'title' | 'access'> & Partial<Pick<AgentThread, 'model' | 'effort' | 'plan'>>, now: number): AgentThread {
  return {
    id: init.id,
    presetId: init.presetId,
    driver: init.driver,
    cwd: init.cwd,
    title: init.title,
    sessionRef: null,
    rewind: null,
    model: init.model ?? null,
    effort: init.effort ?? null,
    runningModel: null,
    access: init.access,
    plan: init.plan ?? false,
    status: 'idle',
    statusText: '',
    entries: [],
    turns: [],
    requests: [],
    queue: [],
    todos: [],
    context: null,
    served: [],
    unseen: false,
    draft: '',
    stash: '',
    suggestion: null,
    limit: null,
    mode: null,
    options: [],
    snooze: null,
    settled: null,
    goal: null,
    handoff: null,
    resident: null,
    createdAt: now,
    updatedAt: now,
  };
}

const runningTurn = (thread: AgentThread): AgentTurn | undefined => {
  const last = thread.turns[thread.turns.length - 1];
  return last && last.status === 'running' ? last : undefined;
};

/**
 * Applies one event. Returns the same object when nothing changed, a new one otherwise (the
 * entries are copied only as far as needed: a streamed word replaces one entry, not the list's
 * identity, so that the page can tell which rows to draw again).
 */
/** Whether a call's output is withheld: a command that prints secrets by nature (shared/secret-commands.ts). */
export function withholds(entry: ToolEntry): boolean {
  return entry.tool === 'command' && (commandPrintsSecrets(entry.detail) || commandPrintsSecrets(entry.title));
}

/**
 * An event as it may leave the process that keeps the thread: what a command that prints secrets printed is replaced
 * before the event is drawn, kept or sent to a page (the reducer withholds it too, for an event that came another way).
 */
export function withheldEvent(thread: AgentThread, event: AgentEvent): AgentEvent {
  if (event.type !== 'tool-output' && event.type !== 'tool-done') return event;
  const entry = thread.entries.find((one) => one.id === event.id);
  if (entry?.kind !== 'tool' || !withholds(entry)) return event;
  if (event.type === 'tool-output') return { ...event, text: '' };
  return { ...event, output: event.output === null ? null : SECRET_OUTPUT_WITHHELD };
}

export function reduceThread(thread: AgentThread, event: AgentEvent, now: number): AgentThread {
  const turn = runningTurn(thread);
  const turnId = turn?.id ?? thread.turns[thread.turns.length - 1]?.id ?? '';
  const touch = (patch: Partial<AgentThread>): AgentThread => ({ ...thread, ...patch, updatedAt: now });
  const replaceEntry = (id: string, change: (entry: Entry) => Entry): Entry[] | null => {
    // From the end: what streams is the last thing said.
    for (let index = thread.entries.length - 1; index >= 0; index -= 1) {
      const entry = thread.entries[index]!;
      if (entry.id !== id) continue;
      const next = change(entry);
      if (next === entry) return null;
      const entries = thread.entries.slice();
      entries[index] = next;
      return entries;
    }
    return null;
  };

  switch (event.type) {
    case 'session': {
      // A session that says its name has taken up whatever was to be taken back. A turn begun before the agent said its
      // model (the first) runs on the model it says.
      const last = thread.turns.at(-1);
      const turns = event.model && last?.status === 'running' && last.model === undefined ? [...thread.turns.slice(0, -1), { ...last, model: event.model }] : thread.turns;
      return touch({ sessionRef: event.sessionRef ?? thread.sessionRef, runningModel: event.model ?? thread.runningModel, rewind: event.sessionRef ? null : thread.rewind, turns });
    }
    case 'session-lost':
      // The provider's handles on the turns so far belong to the session that is gone: nothing can be taken up from them.
      return touch({ sessionRef: null, rewind: null, turns: thread.turns.some((t) => t.anchor !== null) ? thread.turns.map((t) => (t.anchor === null ? t : { ...t, anchor: null })) : thread.turns });
    case 'status':
      if (thread.status === event.status && (event.text === undefined || event.text === thread.statusText)) return thread;
      return touch({ status: event.status, statusText: event.text ?? (event.status === 'failed' ? thread.statusText : '') });
    case 'snooze': {
      const until = event.until !== null && Number.isFinite(event.until) && event.until > 0 ? event.until : null;
      return until === thread.snooze ? thread : touch({ snooze: until });
    }
    case 'settled': {
      const at = event.at !== null && Number.isFinite(event.at) && event.at > 0 ? event.at : null;
      if (at === thread.settled) return thread;
      // What is settled is done with: it does not sleep, and nothing of it is unread.
      return touch(at === null ? { settled: null } : { settled: at, snooze: null, unseen: false, suggestion: null });
    }
    case 'user':
      // Mozel speaks (for the goal, or to report): the conversation is not woken by it, and it is Mozel's line, not the user's.
      if (event.origin) return touch({ suggestion: null, entries: [...thread.entries, { kind: 'user', id: event.id, turn: turnId, text: event.text, images: event.images, at: event.at, origin: event.origin, ...(event.from ? { from: event.from } : {}) }] });
      // Told again of a message it has (who sent it, or that it steered, learnt after the words): the entry is changed in place.
      if (thread.entries.some((entry) => entry.kind === 'user' && entry.id === event.id)) {
        return touch({ entries: thread.entries.map((entry) => (entry.kind === 'user' && entry.id === event.id ? { ...entry, text: event.text, ...(event.sender ? { sender: event.sender } : {}), ...(event.steer ? { steer: true as const } : {}) } : entry)) });
      }
      // The user has spoken: a guess at what they would say is of no use any more, and a conversation they speak in is awake.
      return touch({ suggestion: null, snooze: null, entries: [...thread.entries, { kind: 'user', id: event.id, turn: turnId, text: event.text, images: event.images, at: event.at, ...(event.sender ? { sender: event.sender } : {}), ...(event.steer ? { steer: true as const } : {}) }] });
    case 'goal':
      return touch({ goal: event.goal });
    case 'handed':
      // Another agent: what this one chose (its model, effort, mode) and what it guessed or counted are not the other's.
      return touch({ presetId: event.presetId, driver: event.driver, access: event.access, plan: event.plan, model: null, effort: null, mode: null, options: [], runningModel: null, suggestion: null, limit: null, context: null, handoff: event.from });
    case 'moved':
      return event.cwd === thread.cwd ? thread : touch({ cwd: event.cwd });
    case 'handoff':
      return event.from === thread.handoff ? thread : touch({ handoff: event.from });
    case 'resident':
      return touch({ resident: event.soul === null ? null : { soul: event.soul.slice(0, RESIDENT_SOUL_MAX) } });
    case 'turn-started': {
      // The engine opens the turn first and adds the user's message after it: the message is the turn's own. Its model is
      // the one chosen for it (the plan's while planning), else the one the agent said it runs.
      const model = (thread.plan && thread.planModel ? thread.planModel : thread.model) ?? thread.runningModel;
      const turns: AgentTurn[] = [...thread.turns, { id: event.turn, startedAt: event.at, endedAt: null, status: 'running', error: null, usage: null, cost: null, before: event.before, after: null, files: null, ...(model ? { model } : {}), anchor: null }];
      // A message a host told before any turn began (Orca's first message of a chat, read before Orca began its turn) stood
      // in no turn and was never drawn: it is the first turn's own.
      const orphans = thread.turns.length === 0 && thread.entries.some((entry) => entry.kind === 'user' && entry.turn === '');
      return touch({ turns, status: 'working', statusText: '', ...(orphans ? { entries: thread.entries.map((entry) => (entry.kind === 'user' && entry.turn === '' ? { ...entry, turn: event.turn } : entry)) } : {}) });
    }
    case 'text':
    case 'thinking': {
      const kind = event.type;
      const existing = thread.entries.some((entry) => entry.id === event.id);
      if (!existing) {
        if (event.text === '' && event.done) return thread;
        const entry: TextEntry | ThinkingEntry = { kind, id: event.id, turn: turnId, text: clip(event.text, TEXT_MAX), streaming: !event.done, parent: event.parent, ...(kind === 'thinking' ? { at: now } : {}) };
        return touch({ entries: [...thread.entries, entry] });
      }
      const entries = replaceEntry(event.id, (entry) => {
        if (entry.kind !== 'text' && entry.kind !== 'thinking') return entry;
        const text = event.append ? clip(entry.text + event.text, TEXT_MAX) : event.text === '' && event.done ? entry.text : clip(event.text, TEXT_MAX);
        if (text === entry.text && entry.streaming === !event.done) return entry;
        // A thought that ends now says how long it went on.
        const ended = entry.kind === 'thinking' && entry.streaming && event.done && entry.at !== undefined ? { took: Math.max(0, now - entry.at) } : {};
        return { ...entry, text, streaming: !event.done, ...ended };
      });
      return entries ? touch({ entries }) : thread;
    }
    case 'tool': {
      const fresh: ToolEntry = { kind: 'tool', id: event.id, turn: turnId, name: event.name, tool: event.tool, title: event.title, detail: event.detail, status: 'running', output: '', diff: '', path: event.path, exitCode: null, startedAt: event.at, endedAt: null, parent: event.parent, ...(event.uses ? { uses: event.uses } : {}) };
      if (!thread.entries.some((entry) => entry.id === event.id)) return touch({ entries: [...thread.entries, fresh] });
      // Named again with more of its input (a stream names a call before it has said what for). A command that turns
      // out to print secrets keeps none of what it printed so far.
      const entries = replaceEntry(event.id, (entry) => {
        if (entry.kind !== 'tool') return entry;
        const uses = event.uses ?? entry.uses;
        const named: ToolEntry = { ...entry, name: event.name || entry.name, tool: event.tool, title: event.title || entry.title, detail: event.detail || entry.detail, path: event.path ?? entry.path, ...(uses ? { uses } : {}) };
        return withholds(named) && named.output !== '' ? { ...named, output: SECRET_OUTPUT_WITHHELD } : named;
      });
      return entries ? touch({ entries }) : thread;
    }
    case 'tool-output': {
      const entries = replaceEntry(event.id, (entry) => (entry.kind === 'tool' ? { ...entry, output: withholds(entry) ? SECRET_OUTPUT_WITHHELD : clip(entry.output + event.text, OUTPUT_MAX) } : entry));
      return entries ? touch({ entries }) : thread;
    }
    case 'tool-stoppable': {
      const entries = replaceEntry(event.id, (entry) => (entry.kind === 'tool' ? { ...entry, stoppable: event.stoppable } : entry));
      return entries ? touch({ entries }) : thread;
    }
    case 'leave': {
      const entries = replaceEntry(event.id, (entry) => (entry.kind === 'tool' ? { ...entry, leave: event.leave } : entry));
      return entries ? touch({ entries }) : thread;
    }
    case 'tool-done': {
      const entries = replaceEntry(event.id, (entry) =>
        entry.kind === 'tool'
          ? { ...entry, status: event.status, output: withholds(entry) ? (event.output === null && entry.output === '' ? '' : SECRET_OUTPUT_WITHHELD) : event.output === null ? entry.output : clip(event.output, OUTPUT_MAX), diff: event.diff === null ? entry.diff : clip(event.diff, DIFF_MAX), exitCode: event.exitCode ?? entry.exitCode, endedAt: event.at }
          : entry,
      );
      if (!entries) return thread;
      // What a command printed may say where a server listens: kept, for the pane's bar.
      const done = entries.find((entry) => entry.id === event.id);
      const served = done?.kind === 'tool' && done.tool === 'command' ? mergeServed(thread.served, localAddresses(done.output)) : thread.served;
      return touch({ entries, served });
    }
    case 'request':
      if (thread.requests.some((request) => request.id === event.request.id)) return thread;
      // (A host's card waits for the user without holding the agent: the conversation's state stays as it is.)
      return touch({ requests: [...thread.requests, event.request], status: event.request.kind === 'proposal' ? thread.status : 'waiting', unseen: true });
    case 'request-gone': {
      if (!thread.requests.some((request) => request.id === event.id)) return thread;
      const requests = thread.requests.filter((request) => request.id !== event.id);
      return touch({ requests, status: requests.some((request) => request.kind !== 'proposal') ? 'waiting' : turn ? 'working' : thread.status === 'waiting' ? 'idle' : thread.status });
    }
    case 'todos':
      return touch({ todos: event.todos });
    case 'notice': {
      // A notice said again by its id (a compaction under way, then done): changed where it stands, not added twice.
      const again = replaceEntry(event.id, (entry) => (entry.kind === 'notice' ? (entry.text === event.text && entry.level === event.level ? entry : { ...entry, level: event.level, text: event.text }) : entry));
      if (again) return touch({ entries: again });
      if (thread.entries.some((entry) => entry.kind === 'notice' && entry.id === event.id)) return thread;
      return touch({ entries: [...thread.entries, { kind: 'notice', id: event.id, turn: turnId, level: event.level, text: event.text, ...(event.divider ? { divider: true as const } : {}) }] });
    }
    case 'context':
      return touch({ context: { used: event.used, window: event.window } });
    case 'anchor': {
      if (!turn) return thread;
      return touch({ turns: thread.turns.map((t) => (t.id === turn.id ? { ...t, anchor: event.anchor } : t)) });
    }
    case 'turn-ended': {
      if (!turn) return thread.status === 'working' || thread.status === 'starting' ? touch({ status: event.status === 'failed' ? 'failed' : 'idle', statusText: event.error ?? '' }) : thread;
      const turns = thread.turns.map((t) => (t.id === turn.id ? { ...t, endedAt: event.at, status: event.status, error: event.error, usage: event.usage, cost: event.cost, ...(event.cut ? { cut: true } : {}) } : t));
      // What was still open when the turn ended is over: a call that never answered, a word that never finished.
      const entries = thread.entries.map((entry): Entry => {
        if (entry.turn !== turn.id) return entry;
        if (entry.kind === 'tool' && entry.status === 'running') return { ...entry, status: event.status === 'completed' ? 'done' : 'failed', endedAt: event.at };
        if (entry.kind === 'thinking' && entry.streaming) return { ...entry, streaming: false, ...(entry.at !== undefined ? { took: Math.max(0, event.at - entry.at) } : {}) };
        if (entry.kind === 'text' && entry.streaming) return { ...entry, streaming: false };
        return entry;
      });
      // (A host's card outlives its turn: it waits for the user, not for the run.)
      return touch({ turns, entries, requests: thread.requests.filter((request) => request.kind === 'proposal'), status: event.status === 'failed' ? 'failed' : 'idle', statusText: event.status === 'failed' ? (event.error ?? '') : '', unseen: true });
    }
    case 'checkpoint':
      return touch({ turns: thread.turns.map((t) => (t.id === event.turn ? { ...t, after: event.after, files: event.files } : t)) });
    case 'settings':
      return touch({
        model: event.model === undefined ? thread.model : event.model,
        effort: event.effort === undefined ? thread.effort : event.effort,
        access: event.access ?? thread.access,
        plan: event.plan ?? thread.plan,
        title: event.title ?? thread.title,
        ...(event.tokenLimit !== undefined ? { tokenLimit: event.tokenLimit } : {}),
        ...(event.planModel !== undefined ? { planModel: event.planModel } : {}),
        ...(event.dirs !== undefined ? { dirs: [...event.dirs] } : {}),
        ...(event.sandboxed !== undefined ? { sandboxed: event.sandboxed } : {}),
      });
    case 'suggestion': {
      const next = event.text === null || event.text.trim() === '' ? null : event.text.trim().slice(0, SUGGESTION_MAX);
      return next === thread.suggestion ? thread : touch({ suggestion: next });
    }
    case 'mode': {
      const mode = event.mode === null || event.mode.trim() === '' ? null : event.mode.slice(0, 200);
      if (mode === thread.mode) return thread;
      // A mode that plans is what "Plan" means for such an agent: entering one sets it, leaving one clears it.
      const plans = mode !== null && isPlanMode(mode);
      const planned = thread.mode !== null && isPlanMode(thread.mode);
      return touch({ mode, plan: plans ? true : planned ? false : thread.plan });
    }
    case 'usage':
    case 'background':
      return thread;
    case 'options':
      return JSON.stringify(event.options) === JSON.stringify(thread.options) ? thread : { ...thread, options: event.options };
    case 'limit': {
      const next = event.limit === null ? null : { until: event.limit.until !== null && Number.isFinite(event.limit.until) && event.limit.until > 0 ? event.limit.until : null };
      return (next === null && thread.limit === null) || (next !== null && thread.limit !== null && next.until === thread.limit.until) ? thread : touch({ limit: next });
    }
    case 'queue':
      return touch({ queue: event.queue });
    case 'rewound': {
      // Back to before `turn`: it and everything after it are gone from the conversation.
      const at = thread.turns.findIndex((t) => t.id === event.turn);
      if (at === -1) return thread;
      const gone = new Set(thread.turns.slice(at).map((t) => t.id));
      return touch({ turns: thread.turns.slice(0, at), entries: thread.entries.filter((entry) => !gone.has(entry.turn)), requests: [], todos: [], rewind: event.rewind, status: 'idle', statusText: '' });
    }
    case 'seen':
      return thread.unseen ? { ...thread, unseen: false } : thread;
    case 'unseen':
      return thread.unseen || thread.turns.length === 0 ? thread : { ...thread, unseen: true };
  }
}

/**
 * A thread as it is after the app was closed: nothing runs, nothing streams, nothing is asked.
 * A turn that was running is said to have been interrupted.
 */
export function restThread(thread: AgentThread, now: number): AgentThread {
  const interrupted = thread.turns.some((turn) => turn.status === 'running');
  return {
    ...thread,
    status: 'idle',
    statusText: '',
    requests: [],
    turns: thread.turns.map((turn) => (turn.status === 'running' ? { ...turn, status: 'interrupted', endedAt: turn.endedAt ?? now, closed: true } : turn)),
    entries: thread.entries.map((entry): Entry => {
      if (entry.kind === 'tool' && entry.status === 'running') return { ...entry, status: 'failed', endedAt: entry.endedAt ?? now };
      if ((entry.kind === 'text' || entry.kind === 'thinking') && entry.streaming) return { ...entry, streaming: false };
      return entry;
    }),
    unseen: thread.unseen || interrupted,
  };
}

// ----- the mark of a thread -------------------------------------------------------------------

/**
 * The marks of the sidebar: told apart by shape, not only by colour. The fifth, `failed`, is a ring in the colour of
 * what calls (the beads that speak, decision 0010).
 */
export type Bead = 'waits' | 'failed' | 'works' | 'review' | 'quiet';

/** The folders a conversation may be given besides its own, at most. */
export const DIRS_MAX = 8;

export const BEAD_SAYS: Record<Bead, string> = { waits: 'Waits for you', failed: 'Stopped on an error', works: 'At work', review: 'Has changes to read', quiet: 'Quiet' };

/**
 * A conversation calls for the user: it asks, or has said something they have not looked at.
 * One that was put to sleep calls for nobody until it wakes. Every place that counts or shows
 * what waits (a row's space, the rail, the Dock, the strip under a page) asks here.
 */
export function threadCalls(thread: Pick<ThreadSummary, 'waiting' | 'unseen' | 'snooze'>, now = Date.now()): boolean {
  return (thread.waiting > 0 || thread.unseen) && !(thread.snooze !== null && thread.snooze > now);
}

/**
 * Whether a conversation that is a tab settles by itself now: it has rested for the days the
 * user set, and nothing holds it. What holds it: it is pinned or on screen; it works, asks, or
 * has a message waiting; it said something that was not looked at; words wait in its field or
 * were put aside. (Like a web tab's archive: what is in use stays.)
 */
/** A resident's standing words, at most; and how full its context may grow before a fresh session. */
export const RESIDENT_SOUL_MAX = 4000;
export const RESIDENT_ROTATE_AT = 0.8;

function residentFrom(raw: unknown): { soul: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const soul = (raw as Record<string, unknown>)['soul'];
  return typeof soul === 'string' ? { soul: soul.slice(0, RESIDENT_SOUL_MAX) } : null;
}

/**
 * How a conversation's context is made shorter: by a message the agent knows (Claude Code's /compact, an ACP agent's
 * own compact command), by the driver's own request (Codex's compaction), or by Mozel: a fresh session handed the
 * newest of what was said.
 */
export function compactWay(driver: AgentDriverId, commands: ReadonlyArray<Pick<AgentCommand, 'name'>>): 'message' | 'driver' | 'fresh' {
  if (driver === 'claude') return 'message';
  if (driver === 'codex') return 'driver';
  if (driver === 'acp' && commands.some((command) => command.name.replace(/^\//, '') === 'compact')) return 'message';
  return 'fresh';
}

/** What making it shorter does, in words, by how it is done. */
export function compactWords(way: 'message' | 'driver' | 'fresh'): string {
  return way === 'fresh' ? 'A fresh session, handed the newest of what was said' : 'The agent sums up what was said and goes on from the summary';
}

/** The tokens a conversation has used, in and out, as its agent reported them turn by turn. */
export function tokensUsed(thread: Pick<AgentThread, 'turns'>): number {
  return thread.turns.reduce((sum, turn) => sum + (turn.usage ? turn.usage.input + turn.usage.output : 0), 0);
}

/** True when a conversation has a limit and has used it up. */
export function overLimit(thread: Pick<AgentThread, 'turns' | 'tokenLimit'>): boolean {
  return typeof thread.tokenLimit === 'number' && thread.tokenLimit > 0 && tokensUsed(thread) >= thread.tokenLimit;
}

/** 1 234 567 as "1.2M", 12 345 as "12.3k", as a count of tokens is said. */
export function tokenWords(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k` : String(n);
}

/** "2M", "500k", "1.5m", "750000": a limit of tokens as written; null for what is no such number (or nothing). */
export function parseTokens(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(text.trim().replace(/[,_ ]/g, ''));
  if (!m) return null;
  const n = Math.round(Number(m[1]) * ((m[2] ?? '').toLowerCase() === 'm' ? 1_000_000 : (m[2] ?? '').toLowerCase() === 'k' ? 1_000 : 1));
  return n >= 1_000 && n <= 1_000_000_000 ? n : null;
}

/** What every conversation used in the last `days`: by day (oldest first), by model and by project: Settings › Agents. */
export interface UsageHistory {
  days: Array<{ day: string; tokens: number; cost: number | null; turns: number }>;
  models: Array<{ name: string; tokens: number; cost: number | null; turns: number }>;
  projects: Array<{ name: string; tokens: number; cost: number | null; turns: number }>;
}

/**
 * The turns of every conversation added up (Amp's, OpenCode's and T3 Code's own view of it): a day by the machine's
 * clock, a model as the conversation names it, a project by its folder's name. Cost only where its agent reported one.
 */
export function usageHistory(threads: ReadonlyArray<Pick<AgentThread, 'turns' | 'model' | 'runningModel' | 'cwd'> & { project?: string | null }>, now: number, days = 14): UsageHistory {
  const dayOf = (at: number): string => {
    const d = new Date(at);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  const byDay = new Map<string, { tokens: number; cost: number | null; turns: number }>();
  for (let i = 0; i < days; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    byDay.set(dayOf(d.getTime()), { tokens: 0, cost: null, turns: 0 });
  }
  const add = (map: Map<string, { tokens: number; cost: number | null; turns: number }>, key: string, tokens: number, cost: number | null): void => {
    const row = map.get(key) ?? { tokens: 0, cost: null, turns: 0 };
    row.tokens += tokens;
    row.turns += 1;
    if (cost !== null) row.cost = (row.cost ?? 0) + cost;
    map.set(key, row);
  };
  const byModel = new Map<string, { tokens: number; cost: number | null; turns: number }>();
  const byProject = new Map<string, { tokens: number; cost: number | null; turns: number }>();
  for (const thread of threads) {
    const model0 = thread.runningModel ?? thread.model ?? 'Its default model';
    const project = (thread.project ?? thread.cwd).split(/[\\/]/).filter(Boolean).pop() ?? thread.cwd;
    for (const turn of thread.turns) {
      // Only the days shown: the tables say the same days as the bars.
      const day = byDay.get(dayOf(turn.startedAt));
      if (!turn.usage || !day) continue;
      const tokens = turn.usage.input + turn.usage.output;
      // Each turn under the model it ran on: a conversation whose model changed counts each part where it belongs.
      add(byModel, turn.model ?? model0, tokens, turn.cost);
      add(byProject, project, tokens, turn.cost);
      {
        day.tokens += tokens;
        day.turns += 1;
        if (turn.cost !== null) day.cost = (day.cost ?? 0) + turn.cost;
      }
    }
  }
  const sorted = (map: Map<string, { tokens: number; cost: number | null; turns: number }>) => [...map.entries()].map(([name, row]) => ({ name, ...row })).sort((a, b) => b.tokens - a.tokens);
  return { days: [...byDay.entries()].map(([day, row]) => ({ day, ...row })), models: sorted(byModel), projects: sorted(byProject) };
}

/** A resident whose context is this full begins its next message in a fresh session (Monocode rotates at 80 %). */
export function shouldRotate(thread: Pick<AgentThread, 'resident' | 'context'>): boolean {
  return thread.resident !== null && thread.context !== null && thread.context.window > 0 && thread.context.used / thread.context.window >= RESIDENT_ROTATE_AT;
}

/** What a resident is told at the start of every session it has: what it is, the user's standing words, the projects. */
export function residentInstructions(name: string, soul: string, projects: readonly string[]): string {
  const words = soul.trim() === '' ? '' : `\n\nThe user's standing words for you, for every session:\n\n${soul.trim()}`;
  const where = projects.length === 0 ? '' : `\n\nThe projects open in Mozel, where start_task may put a task (its \`project\`): ${projects.join(', ')}.`;
  return `You are “${name}”, a resident agent of the user's in Mozel: one conversation kept for good, which goes on across sessions (a fresh session is given the newest of what was said) and may work across the user's projects.${words}${where}`;
}

export function settlesByItself(thread: Pick<AgentThread, 'settled' | 'status' | 'requests' | 'queue' | 'unseen' | 'draft' | 'stash' | 'updatedAt'> & { resident?: AgentThread['resident'] }, tab: { pinned: boolean; shown: boolean; merged?: boolean }, days: number, now: number): boolean {
  if (!(days > 0) || thread.settled !== null || tab.pinned || tab.shown || (thread.resident ?? null) !== null) return false;
  if ((thread.status !== 'idle' && thread.status !== 'failed') || thread.requests.length > 0 || thread.queue.length > 0 || thread.unseen) return false;
  if (thread.draft.trim() !== '' || thread.stash.trim() !== '') return false;
  // A task whose pull request was merged is done: it does not wait out the days (T3 Code settles those too).
  return tab.merged === true || now - thread.updatedAt >= days * 86_400_000;
}

/** How long ago something was settled, in a word or two: for a list of what stands on a project's shelf. */
export function agoWords(at: number, now = Date.now()): string {
  const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

/** The times a conversation can be put to sleep until, from `now`: an hour on, this evening (or tomorrow's, after six), tomorrow morning. */
export function snoozeTimes(now: number): Array<{ id: 'hour' | 'evening' | 'morning'; name: string; until: number }> {
  const at = new Date(now);
  const evening = new Date(at.getFullYear(), at.getMonth(), at.getDate() + (at.getHours() >= 18 ? 1 : 0), 18, 0, 0, 0).getTime();
  const morning = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1, 9, 0, 0, 0).getTime();
  return [
    { id: 'hour', name: 'For an Hour', until: now + 60 * 60 * 1000 },
    { id: 'evening', name: at.getHours() >= 18 ? 'Until Tomorrow Evening' : 'Until This Evening', until: evening },
    { id: 'morning', name: 'Until Tomorrow Morning', until: morning },
  ];
}

// ----- words for what a tool does -------------------------------------------------------------

const base = (path: string): string => path.replace(/\/+$/, '').split('/').pop() ?? path;
export const oneLine = (text: string, max = 120): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The kind of a tool by its name, as Claude Code, Codex and ACP agents name theirs. */
export function toolKindOf(name: string): ToolKind {
  const n = name.toLowerCase();
  if (n.startsWith('mcp__')) return 'mcp';
  if (/^(read|notebookread|view|cat|read_file|fs_read)$/.test(n)) return 'read';
  if (/^(edit|multiedit|write|notebookedit|apply_patch|str_replace_editor|create|write_file|filechange)$/.test(n)) return 'edit';
  if (/^(bash|shell|powershell|exec|commandexecution|run_command|local_shell|bashoutput|killshell|killbash)$/.test(n)) return 'command';
  if (/^(grep|glob|search|ls|find|toolsearch|list_dir)$/.test(n)) return 'search';
  if (/^(webfetch|fetch|web_fetch)$/.test(n)) return 'fetch';
  if (/^(websearch|web_search)$/.test(n)) return 'web';
  if (/^(task|agent|subagent|sendmessage|collabagenttoolcall)$/.test(n)) return 'agent';
  if (/^(todowrite|update_plan|taskcreate|taskupdate|tasklist)$/.test(n)) return 'todo';
  if (/^(askuserquestion|request_user_input)$/.test(n)) return 'question';
  if (/^(exitplanmode|enterplanmode)$/.test(n)) return 'plan';
  return 'other';
}

/**
 * What a call names that Agent setup counts: the sub-agent's type a Task or Agent call starts (`subagent_type`), the
 * skill a Skill call loads (`skill`, or `command` as earlier versions of Claude Code called it). Null for any other call.
 */
export function callUses(name: string, input: unknown): string | null {
  const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const named = /^(task|agent)$/i.test(name) ? str(args['subagent_type']) : name === 'Skill' ? str(args['skill']) || str(args['command']) || str(args['name']) : '';
  const word = named.trim().replace(/^\//, '');
  return /^[\w.:@/-]{1,128}$/.test(word) ? word : null;
}

/** What a call does, in a few words, and the file it is about: from the tool's own input. */
export function describeTool(name: string, input: unknown): { tool: ToolKind; title: string; detail: string; path: string | null } {
  const tool = toolKindOf(name);
  const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const file = str(args['file_path']) || str(args['path']) || str(args['notebook_path']) || str(args['filePath']);
  switch (tool) {
    case 'read': {
      const from = typeof args['offset'] === 'number' ? ` from line ${args['offset']}` : '';
      return { tool, title: file ? base(file) : name, detail: file ? `${file}${from}` : '', path: file || null };
    }
    case 'edit':
      return { tool, title: file ? base(file) : name, detail: file, path: file || null };
    case 'command': {
      const command = str(args['command']) || str(args['cmd']) || (Array.isArray(args['command']) ? (args['command'] as unknown[]).map(String).join(' ') : '');
      return { tool, title: oneLine(command || str(args['description']) || name), detail: command, path: null };
    }
    case 'search': {
      const what = str(args['pattern']) || str(args['query']) || str(args['glob']);
      const where = str(args['path']);
      return { tool, title: oneLine(what || name, 80), detail: [what, where && `in ${where}`].filter(Boolean).join(' '), path: null };
    }
    case 'fetch': {
      const url = str(args['url']);
      let host = url;
      try {
        host = new URL(url).host;
      } catch {
        /* not an address: shown as it is */
      }
      return { tool, title: host || name, detail: url, path: null };
    }
    case 'web':
      return { tool, title: oneLine(str(args['query']) || name, 80), detail: str(args['query']), path: null };
    case 'agent':
      return { tool, title: oneLine(str(args['description']) || str(args['subagent_type']) || name, 80), detail: oneLine(str(args['prompt']), 400), path: null };
    case 'todo':
      return { tool, title: 'The list', detail: '', path: null };
    case 'question': {
      const asked = Array.isArray(args['questions']) ? (args['questions'] as unknown[]).map((q) => str((q as Record<string, unknown> | null)?.['question'])).filter(Boolean) : [];
      return { tool, title: asked[0] ? oneLine(asked[0], 80) : 'A question', detail: asked.join('\n'), path: null };
    }
    case 'plan':
      // The plan itself is the call's detail: it stays readable in the conversation after it was answered.
      return { tool, title: 'A plan', detail: str(args['plan']), path: null };
    case 'mcp': {
      const [, server = '', ...rest] = name.split('__');
      return { tool, title: `${rest.join('__') || name}`, detail: server ? `from ${server}` : '', path: null };
    }
    case 'other':
      return { tool, title: name, detail: oneLine(JSON.stringify(input ?? {}), 300), path: null };
  }
}

/** A run of calls in one line of words: "Read 3 files, ran 2 commands, edited parser.ts". */
export function summarizeWork(all: ReadonlyArray<Pick<ToolEntry, 'tool' | 'title'> & { status?: ToolEntry['status'] }>): string {
  // What was refused or failed did not happen: it is counted as that, not as an edit or a command.
  const tools = all.filter((entry) => entry.status !== 'denied' && entry.status !== 'failed');
  const count = (kind: ToolKind): number => tools.filter((entry) => entry.tool === kind).length;
  const names = (kind: ToolKind): string[] => [...new Set(tools.filter((entry) => entry.tool === kind).map((entry) => entry.title))];
  const parts: string[] = [];
  const edited = names('edit');
  if (edited.length === 1) parts.push(`edited ${edited[0]}`);
  else if (edited.length > 1) parts.push(`edited ${edited.length} files`);
  const ran = count('command');
  if (ran > 0) parts.push(`ran ${ran} ${ran === 1 ? 'command' : 'commands'}`);
  const read = names('read');
  if (read.length === 1) parts.push(`read ${read[0]}`);
  else if (read.length > 1) parts.push(`read ${read.length} files`);
  const searched = count('search');
  if (searched > 0) parts.push(`searched ${searched} ${searched === 1 ? 'time' : 'times'}`);
  const web = count('web') + count('fetch');
  if (web > 0) parts.push(`looked at the web ${web} ${web === 1 ? 'time' : 'times'}`);
  const agents = count('agent');
  if (agents > 0) parts.push(`asked ${agents} ${agents === 1 ? 'agent' : 'agents'}`);
  if (count('todo') > 0) parts.push('updated its list');
  if (count('question') > 0) parts.push('asked you');
  if (count('plan') > 0) parts.push('presented a plan');
  const used = count('mcp') + count('other');
  if (used > 0) parts.push(`used ${used} ${used === 1 ? 'tool' : 'tools'}`);
  const denied = all.filter((entry) => entry.status === 'denied').length;
  if (denied > 0) parts.push(`${denied} not allowed`);
  const failed = all.filter((entry) => entry.status === 'failed').length;
  if (failed > 0) parts.push(`${failed} failed`);
  const line = parts.join(', ');
  return line === '' ? '' : line[0]!.toUpperCase() + line.slice(1);
}

// ----- diffs ----------------------------------------------------------------------------------

/** Lines added and removed in a unified diff. */
export function countDiff(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
  }
  return { added, removed };
}

/** A unified diff from hunks as Claude Code reports an edit (`structuredPatch`). */
export function diffFromHunks(hunks: ReadonlyArray<{ oldStart: number; oldLines: number; newStart: number; newLines: number; lines: readonly string[] }>): string {
  return hunks.map((hunk) => [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines].join('\n')).join('\n');
}

/**
 * A unified diff of two texts, for agents that say only "this was there, this is there now"
 * (ACP). Lines are matched by their longest common subsequence; a text too large for that
 * (a product of line counts over two million) is shown as all of the old and all of the new.
 */
export function diffOfTexts(before: string, after: string, context = 3): string {
  if (before === after) return '';
  const a = before === '' ? [] : before.replace(/\n$/, '').split('\n');
  const b = after === '' ? [] : after.replace(/\n$/, '').split('\n');
  type Op = { kind: ' ' | '-' | '+'; text: string };
  const ops: Op[] = [];
  if (a.length * b.length > 2_000_000) {
    for (const text of a) ops.push({ kind: '-', text });
    for (const text of b) ops.push({ kind: '+', text });
  } else {
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        ops.push({ kind: ' ', text: a[i]! });
        i += 1;
        j += 1;
      } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
        ops.push({ kind: '-', text: a[i]! });
        i += 1;
      } else {
        ops.push({ kind: '+', text: b[j]! });
        j += 1;
      }
    }
    for (; i < a.length; i += 1) ops.push({ kind: '-', text: a[i]! });
    for (; j < b.length; j += 1) ops.push({ kind: '+', text: b[j]! });
  }
  // Hunks: every change with `context` unchanged lines around it; changes that close are one hunk.
  const out: string[] = [];
  let index = 0;
  let oldLine = 1;
  let newLine = 1;
  while (index < ops.length) {
    if (ops[index]!.kind === ' ') {
      index += 1;
      oldLine += 1;
      newLine += 1;
      continue;
    }
    const start = Math.max(0, index - context);
    let end = index;
    let quiet = 0;
    for (let k = index; k < ops.length; k += 1) {
      if (ops[k]!.kind === ' ') {
        quiet += 1;
        if (quiet > context * 2) break;
      } else {
        quiet = 0;
        end = k;
      }
    }
    const stop = Math.min(ops.length, end + 1 + context);
    const back = index - start;
    const body = ops.slice(start, stop);
    const oldCount = body.filter((op) => op.kind !== '+').length;
    const newCount = body.filter((op) => op.kind !== '-').length;
    out.push(`@@ -${oldLine - back},${oldCount} +${newLine - back},${newCount} @@`, ...body.map((op) => `${op.kind}${op.text}`));
    for (let k = index; k < stop; k += 1) {
      if (ops[k]!.kind !== '+') oldLine += 1;
      if (ops[k]!.kind !== '-') newLine += 1;
    }
    index = stop;
  }
  return out.join('\n');
}

// ----- what a turn is made of, for the page ----------------------------------------------------

/**
 * The entries of a thread as the page shows them: each user message, then what the agent said,
 * with every run of calls between two things said folded into one "work" block. What a
 * sub-agent said and did stands under the call that started it.
 */
export type Block =
  | { kind: 'user'; entry: UserEntry }
  | { kind: 'text'; entry: TextEntry }
  | { kind: 'thinking'; entry: ThinkingEntry }
  | { kind: 'work'; id: string; tools: ToolEntry[]; inside: Map<string, Entry[]> }
  | { kind: 'notice'; entry: NoticeEntry };

export function blocksOf(entries: readonly Entry[]): Block[] {
  const blocks: Block[] = [];
  const inside = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (entry.kind === 'user' || entry.kind === 'notice') {
      blocks.push(entry.kind === 'user' ? { kind: 'user', entry } : { kind: 'notice', entry });
      continue;
    }
    if (entry.parent !== null) {
      const list = inside.get(entry.parent) ?? [];
      list.push(entry);
      inside.set(entry.parent, list);
      continue;
    }
    if (entry.kind === 'tool') {
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'work') last.tools.push(entry);
      else blocks.push({ kind: 'work', id: entry.id, tools: [entry], inside });
      continue;
    }
    // A thought with nothing in it (some providers open one and never fill it) is not shown.
    if (entry.kind === 'thinking' && entry.text.trim() === '' && !entry.streaming) continue;
    blocks.push(entry.kind === 'text' ? { kind: 'text', entry } : { kind: 'thinking', entry });
  }
  return blocks;
}

/**
 * The blocks of a turn that a conversation shows under the setting (`AgentWork`). The user's
 * own words, what went wrong and whatever asks the user (`asking`: the calls a request waits on)
 * always are; of the agent's work, as much as was asked for. `running`: the turn has not ended.
 */
export function blocksShown(blocks: readonly Block[], work: AgentWork, asking: ReadonlySet<string | null>, running = false): Block[] {
  if (work === 'all') return [...blocks];
  // The last answer only: of each stretch between two messages of the user's (a message sent into a
  // turn parts it), the last thing the agent said; of the stretch that still runs, nothing yet.
  const answers = new Set<Block>();
  if (work === 'last') {
    let last: Block | null = null;
    for (const block of blocks) {
      if (block.kind === 'user') {
        if (last) answers.add(last);
        last = null;
      } else if (block.kind === 'text') last = block;
    }
    if (last && !running) answers.add(last);
  }
  const out: Block[] = [];
  for (const block of blocks) {
    if (block.kind === 'user' || block.kind === 'notice') out.push(block);
    else if (block.kind === 'text') {
      if (work !== 'last' || answers.has(block)) out.push(block);
    } else if (block.kind === 'thinking') {
      if (work === 'failed') out.push(block);
    } else {
      // Of a line of work, the calls that are still to be looked at: one that runs, one that did not happen, one that asks.
      const tools = block.tools.filter((tool) => asking.has(tool.id) || (work === 'failed' && tool.status !== 'done'));
      if (tools.length > 0) out.push({ ...block, tools });
    }
  }
  return out;
}

/**
 * Where the words of a search stand in what was said in a conversation (your messages and the
 * agent's answers; not its thoughts, not its calls): the lines that hold every word, each cut to
 * what stands around the first of them, the newest first. Nothing for a search without a word of
 * three letters (two in Chinese, Japanese or Korean): it would find everything.
 */
export function searchSaid(thread: Pick<AgentThread, 'entries'>, query: string, limit = 2): Array<{ entry: string; line: string }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.some((word) => word.length >= 3 || (word.length >= 2 && /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(word)))) return [];
  const found: Array<{ entry: string; line: string }> = [];
  for (let at = thread.entries.length - 1; at >= 0 && found.length < limit; at -= 1) {
    const entry = thread.entries[at]!;
    if ((entry.kind !== 'user' && entry.kind !== 'text') || (entry.kind === 'text' && entry.parent !== null)) continue;
    const text = entry.text.replace(/\s+/g, ' ');
    const lower = text.toLowerCase();
    if (!words.every((word) => lower.includes(word))) continue;
    const first = Math.min(...words.map((word) => lower.indexOf(word)));
    const from = Math.max(0, first - 30);
    found.push({ entry: entry.id, line: `${from > 0 ? '…' : ''}${text.slice(from, from + 110).trim()}${from + 110 < text.length ? '…' : ''}` });
  }
  return found;
}

/** The word of a search that Find is opened with in the conversation it was found in: its longest (Find looks for one run of letters, a search for every word). */
export function findWord(query: string): string {
  return query.split(/\s+/).filter(Boolean).reduce((longest, word) => (word.length > longest.length ? word : longest), '');
}

/** How many addresses of a conversation are kept for its pane's bar. */
// ----- what the field understands -------------------------------------------------------------

/** A part of the field's words that means more than its letters: marked by a ground behind it. The words stay plain text. */
export interface FieldMark {
  from: number;
  to: number;
  kind: 'command' | 'file' | 'code' | 'fence' | 'spot' | 'pull' | 'model' | 'heading' | 'quote' | 'bullet' | 'conversation';
}

/**
 * How words in the field are written, drawn behind the field's own letters without changing how wide any is (decision
 * 0009): `strong` (between `**` or `__`), `strike` (between `~~`), `link` (a Markdown link's words, or an address
 * written out), `title` (a heading's words). Never inside code.
 */
export interface FieldStyle {
  from: number;
  to: number;
  /**
   * How the words are written; `sign` is Markdown's own mark (`**`, `~~`, `*`, a link's brackets and address, a heading's
   * `#`), drawn quiet while the caret is outside what it marks (T3 Code's habit).
   */
  kind: 'strong' | 'strike' | 'link' | 'title' | 'em' | 'sign';
  /** A sign's whole construct: while the caret stands in it (or at its edges), the sign is drawn as plainly as words. */
  around?: { from: number; to: number };
}

/**
 * What in the field's words is a command (a slash and a known name, at the very start), a file
 * named with an at sign, code between backticks, a fenced block, or the number of an element
 * that is marked on a page for this message (`[2]`). In the order they stand; no two overlap:
 * a fence wins over what is in it, code over a name in it.
 */
/**
 * The models an `@` and part of a name stand for, best first: every word of what was typed (words are joined by `:`,
 * `/` or `-`, since a name in the field has no spaces) begins a word of the model's name or id; two letters at least.
 * As T3 Code's composer offers them; taken, the field gets `modelMention` (the conversation's own model stays).
 */
export function modelMentions(models: readonly AgentModel[], typed: string, limit = 4): AgentModel[] {
  const words = typed.toLowerCase().split(/[:/\s-]+/).filter(Boolean);
  if (words.join('').length < 2) return [];
  const starts = (word: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u');
  const tokens = words.map(starts);
  const hits = models.filter((model) => {
    const names = `${model.name} ${model.id}`.toLowerCase();
    return tokens.every((token) => token.test(names));
  });
  const first = words[0]!;
  return hits.sort((a, b) => Number(b.name.toLowerCase().startsWith(first) || b.id.toLowerCase().startsWith(first)) - Number(a.name.toLowerCase().startsWith(first) || a.id.toLowerCase().startsWith(first))).slice(0, limit);
}

/**
 * Whether the user named a model in a conversation, as the list of `@` writes it: a word of their own in their
 * messages (at the start of a line or after a space, a comma or a bracket), not text inside something else.
 */
export function userNamedModel(texts: readonly string[], model: string): boolean {
  const escaped = model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = new RegExp(`(^|[\\s,(])${escaped}(?=$|[\\s,.;:!?)])`, 'm');
  return texts.some((text) => word.test(text));
}

/** How a model named for the agent is written in a message: no at sign (the field would take it for a file). */
export const modelMention = (presetId: string, modelId: string): string => `model:${presetId}/${modelId}`;

export function fieldMarks(text: string, commands: readonly string[] = [], spots: readonly number[] = [], pulls: readonly number[] = []): FieldMark[] {
  const marks: FieldMark[] = [];
  const free = (from: number, to: number): boolean => !marks.some((mark) => from < mark.to && to > mark.from);
  // Fenced blocks: from a line that opens with three backticks or more to the line that closes with as many, or to the end.
  let open: { from: number; ticks: number } | null = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const ticks = /^ {0,3}(`{3,})/.exec(line)?.[1]?.length ?? 0;
    if (open === null && ticks > 0) open = { from: at, ticks };
    else if (open !== null && ticks >= open.ticks && /^ {0,3}`+\s*$/.test(line)) {
      marks.push({ from: open.from, to: at + line.length, kind: 'fence' });
      open = null;
    }
    at += line.length + 1;
  }
  if (open !== null) marks.push({ from: open.from, to: text.length, kind: 'fence' });
  for (const match of text.matchAll(/`[^`\n]+`/g)) {
    if (free(match.index, match.index + match[0].length)) marks.push({ from: match.index, to: match.index + match[0].length, kind: 'code' });
  }
  const command = /^\/([A-Za-z][\w:-]*)(?=\s|$)/.exec(text);
  if (command && commands.includes(command[1]!) && free(0, command[0].length)) marks.push({ from: 0, to: command[0].length, kind: 'command' });
  for (const match of text.matchAll(/(^|[\s(])(@[^\s@`]+)/g)) {
    // What ends a sentence is not part of the name.
    const name = match[2]!.replace(/[.,;:!?)]+$/, '');
    const from = match.index + match[1]!.length;
    if (name.length > 1 && /[\p{L}\p{N}]/u.test(name) && free(from, from + name.length)) marks.push({ from, to: from + name.length, kind: 'file' });
  }
  if (spots.length > 0) {
    for (const match of text.matchAll(/\[(\d{1,2})\]/g)) {
      if (spots.includes(Number(match[1])) && free(match.index, match.index + match[0].length)) marks.push({ from: match.index, to: match.index + match[0].length, kind: 'spot' });
    }
  }
  // A model named for the agent (`model:<agent>/<model>`, what the list of `@` writes): read wherever it stands.
  for (const match of text.matchAll(/(^|[\s,(["'])(model:[A-Za-z][\w-]*\/[^\s,"'`]+)/g)) {
    const name = match[2]!.replace(/[.;:!?)\]]+$/, '');
    const from = match.index + match[1]!.length;
    if (free(from, from + name.length)) marks.push({ from, to: from + name.length, kind: 'model' });
  }
  // Markdown's own signs at the start of a line (a heading's, a quote's, a list item's and its box): a ground, as the
  // field's words are written in Markdown and stay so (shared/compose.ts writes them on as one goes).
  let start = 0;
  for (const line of text.split('\n')) {
    const sign = /^( {0,3})(#{1,6} |(?:> ?)+|(?:[-*+]|\d{1,9}[.)]) (?:\[[ xX]\] )?)/.exec(line);
    if (sign) {
      const from = start + sign[1]!.length;
      const to = from + sign[2]!.trimEnd().length;
      const kind = sign[2]!.startsWith('#') ? 'heading' : sign[2]!.startsWith('>') ? 'quote' : 'bullet';
      if (to > from && free(from, to)) marks.push({ from, to, kind });
    }
    start += line.length + 1;
  }
  // Where a quote of another conversation says it is from (the list of `@` writes it): the conversation, as a thing.
  for (const match of text.matchAll(/^From the conversation “[^”\n]{1,200}”(?: \(mozel:\/\/conversation\/[A-Za-z0-9-]{8,64}\))?\.$/gm)) {
    if (free(match.index, match.index + match[0].length)) marks.push({ from: match.index, to: match.index + match[0].length, kind: 'conversation' });
  }
  // A pull request chosen from the list of `#`, by its number.
  if (pulls.length > 0) {
    for (const match of text.matchAll(/(^|[^\w#])(#(\d{1,7}))(?!\d)/g)) {
      const from = match.index + match[1]!.length;
      if (pulls.includes(Number(match[3])) && free(from, from + match[2]!.length)) marks.push({ from, to: from + match[2]!.length, kind: 'pull' });
    }
  }
  return marks.sort((a, b) => a.from - b.from);
}

/** The styles of the field's words (`FieldStyle`), given its marks: nothing inside code or a fenced block is styled. */
export function fieldStyles(text: string, marks: readonly FieldMark[]): FieldStyle[] {
  const styles: FieldStyle[] = [];
  const code = marks.filter((mark) => mark.kind === 'code' || mark.kind === 'fence');
  const plain = (from: number, to: number): boolean => !code.some((mark) => from < mark.to && to > mark.from);
  /** The signs at both ends of a construct, each knowing the whole of it. */
  const signs = (from: number, to: number, open: number, close: number): void => {
    const around = { from, to };
    styles.push({ from, to: from + open, kind: 'sign', around });
    if (close > 0) styles.push({ from: to - close, to, kind: 'sign', around });
  };
  let start = 0;
  for (const line of text.split('\n')) {
    const heading = /^( {0,3}#{1,6} +)(\S.*)$/.exec(line);
    if (heading) {
      const from = start + heading[1]!.length;
      if (plain(from, start + line.length)) {
        styles.push({ from, to: start + line.length, kind: 'title' });
        signs(start, start + line.length, heading[1]!.length, 0);
      }
    }
    start += line.length + 1;
  }
  const strong: Array<{ from: number; to: number }> = [];
  for (const match of text.matchAll(/(?<![\w*])\*\*(?=\S)([^\n]*?\S)\*\*(?!\*)|(?<![\w_])__(?=\S)([^\n]*?\S)__(?![\w_])/g)) {
    strong.push({ from: match.index, to: match.index + match[0].length });
    if (plain(match.index, match.index + match[0].length)) {
      styles.push({ from: match.index + 2, to: match.index + match[0].length - 2, kind: 'strong' });
      signs(match.index, match.index + match[0].length, 2, 2);
      // Bold and italic at once (`***both***`): the inside of the pair is an italic run of its own.
      const inner = match[0].slice(2, -2);
      if (/^([*_])[^*_\n]*[^\s*_]\1$/.test(inner) && !/^[*_]\s/.test(inner)) {
        styles.push({ from: match.index + 3, to: match.index + match[0].length - 3, kind: 'em' });
        signs(match.index + 2, match.index + match[0].length - 2, 1, 1);
      }
    }
  }
  // Italics: one star or underscore on each side, not part of a pair, not inside a word (snake_case stays plain).
  for (const match of text.matchAll(/(?<![\w*])\*(?![*\s])([^\n*]*?[^\s*])\*(?![\w*])|(?<![\w_])_(?![_\s])([^\n_]*?[^\s_])_(?![\w_])/g)) {
    const from = match.index;
    const to = from + match[0].length;
    if (!plain(from, to) || strong.some((one) => from >= one.from && to <= one.to && !(from === one.from + 1 && to === one.to - 1))) continue;
    styles.push({ from: from + 1, to: to - 1, kind: 'em' });
    signs(from, to, 1, 1);
  }
  for (const match of text.matchAll(/~~(?=\S)([^\n]*?\S)~~/g)) {
    if (plain(match.index, match.index + match[0].length)) {
      styles.push({ from: match.index + 2, to: match.index + match[0].length - 2, kind: 'strike' });
      signs(match.index, match.index + match[0].length, 2, 2);
    }
  }
  const links: Array<{ from: number; to: number }> = [];
  for (const match of text.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)) {
    links.push({ from: match.index, to: match.index + match[0].length });
    if (plain(match.index, match.index + match[0].length)) {
      styles.push({ from: match.index + 1, to: match.index + 1 + match[1]!.length, kind: 'link' });
      // The bracket before, and the bracket after with the address: what the words link to is a sign too.
      signs(match.index, match.index + match[0].length, 1, match[0].length - 1 - match[1]!.length);
    }
  }
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>()`]+/g)) {
    const address = match[0].replace(/[.,;:!?'"]+$/, '');
    const from = match.index;
    const to = from + address.length;
    if (plain(from, to) && !links.some((link) => from < link.to && to > link.from)) styles.push({ from, to, kind: 'link' });
  }
  return styles.sort((a, b) => a.from - b.from || a.to - b.to);
}

// ----- what was pasted beside the field -------------------------------------------------------

/** A paste this long, or of this many lines, does not go into the field: it stands beside it and goes with the message. */
export const PASTE_APART_CHARS = 2000;
export const PASTE_APART_LINES = 30;

export function pasteStandsApart(text: string): boolean {
  return text.length >= PASTE_APART_CHARS || text.split('\n').length >= PASTE_APART_LINES;
}

/** How a paste beside the field is named: by its lines, or by its length when it is one long line. */
export function pasteName(text: string): string {
  const lines = text.split('\n').length;
  return lines > 1 ? `${lines.toLocaleString('en-US')} lines` : `${text.length.toLocaleString('en-US')} characters`;
}

/**
 * The message as the agent gets it: the words, then each paste in a fence that the paste
 * itself cannot close (one backtick more than the longest run in it, three at least).
 */
/** Words quoted from answers, before the user's own: each a quote block (`> ` lines), so the agent tells them apart. */
export function withQuotes(text: string, quotes: readonly string[]): string {
  const blocks = quotes.map((quote) => quote.trim().split('\n').map((line) => (line === '' ? '>' : `> ${line}`)).join('\n')).filter((block) => block !== '');
  return [...blocks, text.trim() === '' ? '' : text].filter((part) => part !== '').join('\n\n');
}

export function withPastes(text: string, pastes: readonly string[]): string {
  const blocks = pastes.map((paste) => {
    const longest = Math.max(2, ...[...paste.matchAll(/`+/g)].map((run) => run[0].length));
    const marks = '`'.repeat(longest + 1);
    return `${marks}\n${paste.replace(/\n+$/, '')}\n${marks}`;
  });
  return [text.trimEnd(), ...blocks].filter((part) => part !== '').join('\n\n');
}

/**
 * A sent message taken apart again (`withPastes` the other way): the words, and each paste in the order it stands, so
 * that the message shows a paste shortened as the field did. A paste is a fence with no language that stands as a
 * paragraph of its own and is as long as a paste that stood beside the field (its last line end is one the fence took
 * away), or that holds what a command printed (`$ ` first, `shellPaste`). Any other fence stays in the words.
 */
export function pastesOf(text: string): { words: string; pastes: string[] } {
  const pastes: string[] = [];
  const words: string[] = [];
  let from = 0;
  for (const match of text.matchAll(/(?:^|\n\n)(`{3,})\n([\s\S]*?)\n\1(?=\n\n|(?![\s\S]))/g)) {
    const body = match[2] ?? '';
    if (!pasteStandsApart(`${body}\n`) && !body.startsWith('$ ')) continue;
    words.push(text.slice(from, match.index));
    pastes.push(body);
    from = match.index + match[0].length;
  }
  if (pastes.length === 0) return { words: text, pastes };
  words.push(text.slice(from));
  return { words: words.map((part) => part.replace(/^\n+|\n+$/g, '')).filter((part) => part !== '').join('\n\n'), pastes };
}

/** What `!` before a command shows of it with the next message: the command and what it printed, cut from the front. */
export const SHELL_OUTPUT_MAX = 20_000;
export function shellPaste(command: string, output: string, code: number | null): string {
  const cut = output.length > SHELL_OUTPUT_MAX ? `… (the beginning is left out)\n${output.slice(output.length - SHELL_OUTPUT_MAX)}` : output;
  const end = code === null ? '(stopped: it ran too long)' : code === 0 ? '' : `(exit ${code})`;
  return [`$ ${command}`, cut.replace(/\n+$/, ''), end].filter((part) => part !== '').join('\n');
}

const SERVED_MAX = 6;

/**
 * The addresses on this machine in what a command printed (`http://localhost:5173/`,
 * `http://127.0.0.1:3000`, `http://[::1]:8080/docs`, `http://0.0.0.0:8000`), in the order
 * they stand, each once. Only those: an address elsewhere in the world is a link in the
 * output, not something a conversation "serves". `0.0.0.0` (every interface) is opened as
 * `localhost`. Nothing is taken from the text but what matches this shape.
 */
export function localAddresses(text: string): string[] {
  const found: string[] = [];
  // The name has to end where it ends (`localhost.example.com` is another machine), and the address has to begin
  // where it begins (not in the middle of a path or of another address).
  for (const match of text.matchAll(/(?<![\w/:.-])https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d{1,5})?(?![\w-]|\.[\w-])(\/[^\s<>"'`)\]]*)?/g)) {
    if (match[2] && Number(match[2].slice(1)) > 65535) continue;
    const host = match[1] === '0.0.0.0' ? 'localhost' : match[1]!;
    const scheme = match[0].startsWith('https') ? 'https' : 'http';
    const address = `${scheme}://${host}${match[2] ?? ''}${(match[3] ?? '/').replace(/[.,;:!?]+$/, '') || '/'}`;
    if (address.length <= 300 && !found.includes(address)) found.push(address);
  }
  return found;
}

/** The addresses kept, with new ones before them: the newest first, each once, no more than a few. */
function mergeServed(kept: readonly string[], found: readonly string[]): string[] {
  if (found.length === 0) return kept as string[];
  const next = [...[...found].reverse(), ...kept.filter((address) => !found.includes(address))].slice(0, SERVED_MAX);
  return next.length === kept.length && next.every((address, index) => address === kept[index]) ? (kept as string[]) : next;
}

/** A thread's first words as its name, when it has none of its own. */
export function titleFromPrompt(text: string, max = 72): string {
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/\s+/g, ' '))
      .find((l) => l !== '') ?? '';
  if (line === '') return 'New task';
  return line.length <= max ? line : `${line.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

// ----- a thread in a line, for the sidebar and for notices -------------------------------------

/** What every part of the window that is not the conversation itself knows of a thread. */
export interface ThreadSummary {
  id: string;
  title: string;
  presetId: string;
  driver: AgentDriverId;
  cwd: string;
  status: AgentStatus;
  statusText: string;
  /** The request that waits for the user, in a line; null when none does. */
  ask: { id: string; kind: AgentRequest['kind']; title: string; detail: string; choices: PermissionChoice[]; /** A permission's tool and what it is about (a file's name), for a line that says it plainly. */ tool?: ToolKind; what?: string } | null;
  /** How many requests wait. */
  waiting: number;
  /** When the request that waits was made (epoch ms); null when none waits. */
  askAt: number | null;
  /** Why its last turn stopped on an error, in a line; null unless it did. */
  failed: string | null;
  unseen: boolean;
  /** What it does right now, in a few words (the call that runs), or '' when it only thinks or rests. */
  doing: string;
  /** The last thing it said, cut to a line or two. */
  lastSaid: string;
  /** When the turn that runs began; null when none does. */
  workingSince: number | null;
  /**
   * The helpers it asked for that run now (its own sub-agents: Claude Code's Task, Codex's spawned agents): what a
   * figure carries turning round it. One level only: a helper's own helpers are its own.
   */
  helpers: number;
  queued: number;
  /** The addresses on this machine its commands printed, the newest first. */
  served: string[];
  /** Asleep until this time (epoch ms); null when awake. */
  snooze: number | null;
  /** Settled at this time (it has no tab: it stands on its project's shelf); null otherwise. */
  settled: number | null;
  /** A resident: kept for good (the field over any app can speak to it). */
  resident: boolean;
  /** The provider said its usage limit is reached and resets at this time; null otherwise (also when it did not say when). */
  limited: number | null;
  updatedAt: number;
  /**
   * What it runs on, as its host says it (shared/host-words.ts puts it in words for the row): the agent's program by the
   * host's instance id and the model by its id, null where the host did not say. Absent on a conversation of Mozel's own.
   */
  runsOn?: { agent: string; model: string | null } | null;
}

export function summaryOf(thread: AgentThread): ThreadSummary {
  // What holds the agent first; a host's card, which holds nothing, after it.
  const request = thread.requests.find((one) => one.kind !== 'proposal') ?? thread.requests[0];
  let ask: ThreadSummary['ask'] = null;
  // A command's detail is the command in full; a file's is a path that says no more than its name.
  if (request?.kind === 'permission') ask = { id: request.id, kind: 'permission', title: `${request.name}: ${request.title}`, detail: request.tool === 'command' ? request.detail : '', choices: request.choices, tool: request.tool, what: request.title };
  else if (request?.kind === 'question') ask = { id: request.id, kind: 'question', title: request.questions[0]?.question ?? 'A question', detail: '', choices: [] };
  else if (request?.kind === 'plan') ask = { id: request.id, kind: 'plan', title: 'A plan to approve', detail: oneLine(request.plan, 200), choices: [] };
  else if (request?.kind === 'secret') ask = { id: request.id, kind: 'secret', title: `Asks for ${request.label}`, detail: '', choices: [] };
  else if (request?.kind === 'link') ask = { id: request.id, kind: 'link', title: `Asks to link ${request.target}`, detail: '', choices: [] };
  else if (request?.kind === 'feedback') ask = { id: request.id, kind: 'feedback', title: 'A report for the T3 team to approve', detail: '', choices: [] };
  else if (request?.kind === 'proposal') ask = { id: request.id, kind: 'proposal', title: request.proposal.of === 'bot' ? `create ${request.proposal.title}, a new bot?` : request.proposal.of === 'import' ? `import ${request.proposal.title}?` : `${request.proposal.title.charAt(0).toLowerCase()}${request.proposal.title.slice(1)}?`, detail: '', choices: [] };
  let doing = '';
  let lastSaid = '';
  // Helpers at work: a call of this turn that still runs, and one the agent keeps at work in the background after its
  // call returned (Claude Code 2.x starts sub-agents in the background: the call answers "launched" at once, the
  // sub-agent goes on, and its task says when it ends: the call alone would show the helper for a moment only).
  let helpers = 0;
  let thisTurn = true;
  const turnRuns = runningTurn(thread) !== undefined;
  for (let index = thread.entries.length - 1; index >= 0; index -= 1) {
    const entry = thread.entries[index]!;
    if (entry.kind === 'user') {
      thisTurn = false;
      continue;
    }
    if (entry.kind !== 'tool' || entry.tool !== 'agent' || entry.parent !== null) continue;
    if (entry.stoppable === true || (thisTurn && turnRuns && entry.status === 'running')) helpers += 1;
  }
  for (let index = thread.entries.length - 1; index >= 0 && (doing === '' || lastSaid === ''); index -= 1) {
    const entry = thread.entries[index]!;
    if (doing === '' && entry.kind === 'tool' && entry.status === 'running' && entry.parent === null) doing = entry.title;
    // A board's drawing (its fenced `board-ops` block, shared/board-ai.ts) is for the board, not words to show in a row.
    if (lastSaid === '' && entry.kind === 'text' && entry.parent === null && entry.text.trim() !== '') lastSaid = entry.text.replace(/(^|\n)(`{3,})board-ops[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g, '$1').trim().slice(-400);
    if (entry.kind === 'user') break;
  }
  const running = runningTurn(thread);
  return {
    id: thread.id,
    title: thread.title,
    presetId: thread.presetId,
    driver: thread.driver,
    cwd: thread.cwd,
    status: thread.status,
    statusText: thread.statusText,
    ask,
    waiting: thread.requests.length,
    askAt: request?.at ?? null,
    failed: thread.status === 'failed' ? oneLine(thread.turns.at(-1)?.error ?? '', 160) || 'It stopped on an error' : null,
    unseen: thread.unseen,
    doing,
    lastSaid,
    workingSince: running?.startedAt ?? null,
    helpers,
    queued: thread.queue.length,
    served: thread.served,
    snooze: thread.snooze,
    settled: thread.settled,
    resident: thread.resident !== null,
    limited: thread.limit?.until ?? null,
    updatedAt: thread.updatedAt,
  };
}

// ----- which driver a preset is spoken to with ---------------------------------------------------

/** How a preset's program is run: in a terminal as it is, or behind Mozel's own conversation by one of the drivers. */
export type PresetDriver = 'auto' | 'terminal' | AgentDriverId;

/**
 * The driver a preset is spoken to with; null runs it in a terminal. Left to itself ("auto", or
 * a preset from before there were drivers) the program's own name decides.
 */
/**
 * The agents Mozel knows by name: the programs it has a way of its own to speak with, each by
 * the name its program is started with. The desk offers them also where no preset names them
 * yet. (An agent of the Agent Client Protocol is any program: it has no name to know.)
 */
export const KNOWN_AGENTS: ReadonlyArray<{ id: string; driver: AgentDriverId; name: string; command: string; args: readonly string[] }> = [
  { id: 'claude', driver: 'claude', name: 'Claude Code', command: 'claude', args: [] },
  { id: 'codex', driver: 'codex', name: 'Codex', command: 'codex', args: [] },
  // An agent that speaks the Agent Client Protocol itself, by its own command.
  { id: 'opencode', driver: 'acp', name: 'OpenCode', command: 'opencode', args: ['acp'] },
];

/** A command's program, as its name says it (no folder, no Windows ending, lower case). */
export function programName(command: string): string {
  return command.trim().split(/[\\/]/).pop()?.toLowerCase().replace(/\.(exe|cmd)$/, '') ?? '';
}

export function driverOf(preset: { command: string; args: readonly string[]; driver?: PresetDriver | undefined }): AgentDriverId | null {
  const chosen = preset.driver ?? 'auto';
  if (chosen === 'terminal') return null;
  if (chosen !== 'auto') return chosen;
  const program = programName(preset.command);
  if (program === 'claude') return 'claude';
  if (program === 'codex') return 'codex';
  // Agents that speak ACP themselves when told to: OpenCode (`opencode acp`), the Gemini CLI (`gemini --experimental-acp`).
  if (program === 'opencode' && preset.args.includes('acp')) return 'acp';
  if (program === 'gemini' && preset.args.some((arg) => arg === '--experimental-acp' || arg === '--acp')) return 'acp';
  return null;
}

// ----- a thread as it was saved -----------------------------------------------------------------

const TOOL_KINDS: readonly ToolKind[] = ['read', 'edit', 'command', 'search', 'fetch', 'web', 'agent', 'todo', 'question', 'plan', 'mcp', 'other'];
const ACCESS_IDS: readonly AgentAccess[] = ['supervised', 'accept-edits', 'auto', 'full'];
const DRIVER_IDS: readonly AgentDriverId[] = ['claude', 'codex', 'acp'];

/**
 * A thread read back from its file, or null when the record is not one. The file is Mozel's
 * own, but it is read like anything from disk: every field is checked for its kind, what is
 * not a thread's is dropped, and what cannot be true after a restart (a running turn, a
 * streaming word, a waiting request) is put to rest by `restThread`.
 */
/** One window of a plan's usage, as the agent's own program reports it. */
export interface UsageWindow {
  /** Which of the program's windows it is ("five_hour", "model:Fable", "codex:primary"): a report replaces its namesake. */
  key: string;
  /** "5 hours", "the week", "the week of Opus": what the program calls it, in Mozel's words. */
  name: string;
  /** Its name on the meter: "5h", "Week", "Opus". */
  short: string;
  /** How long it is (minutes), where that is known: the meter shows the shorter first. */
  minutes: number | null;
  /** A window of one model or one kind of use (Opus, a model's own week, another app's): on the meter only when it binds. */
  scoped: boolean;
  /** How much is used, 0 to 100; null where the program says only where it stands. */
  used: number | null;
  /** When it begins anew (milliseconds); null where it is not said. */
  resetsAt: number | null;
  state: 'ok' | 'warning' | 'reached';
}

/**
 * What a program reported at once. `whole`: everything it knows (Claude Code's `get_usage`, Codex's read), which replaces
 * what was known; otherwise only the windows it names (Claude Code's `rate_limit_event`, Codex's update of one limit).
 */
export interface UsageReport {
  whole: boolean;
  windows: UsageWindow[];
  /** The plan, in the program's word ("max", "pro", "plus"); null or absent where it did not say. */
  plan?: string | null;
  /** The program said a plan's limits do not apply to how it is signed in (an API key, Bedrock, Vertex): nothing to show. */
  unavailable?: boolean;
}

/** A plan's usage as Mozel knows it: one per program (it is the account's, shared by its conversations), in memory only. */
export interface AgentUsage {
  driver: AgentDriverId;
  windows: UsageWindow[];
  plan: string | null;
  unavailable: boolean;
  /** When the program last said something of it. */
  at: number;
  /**
   * Where a host said it: the host's provider instance (T3 Code's `claudeAgent`) and its name as the
   * host shows it ("Claude"). Absent: Mozel's own engine heard it from the program, one per driver.
   */
  source?: { id: string; name: string };
  /**
   * The provider's kind as the hosts and the logs name it (`claude`, `codex`, `gemini`, `opencode`, …): what a Plan usage
   * widget's `program` picks (shared/host-usage.ts `usageKind` where it is absent).
   */
  provider?: string;
  /** Nothing a meter can show was reported for this provider: the plain sentence said in its place ("Not reported by T3 Code"). */
  says?: string;
}

/** Codex's own words for its windows: by their length. */
export function usageWindowName(minutes: number | null): string {
  if (minutes === null || minutes <= 0) return 'the limit';
  if (minutes === 7 * 24 * 60) return 'the week';
  if (minutes % (24 * 60) === 0) return minutes === 24 * 60 ? 'the day' : `${minutes / (24 * 60)} days`;
  if (minutes % 60 === 0) return `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

/** The same, short, for the meter: "5h", "Week", "Day", "90m". */
export function usageWindowShort(minutes: number | null): string {
  if (minutes === null || minutes <= 0) return 'Limit';
  if (minutes === 7 * 24 * 60) return 'Week';
  if (minutes === 24 * 60) return 'Day';
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/**
 * A new report folded into what was known. A whole one replaces it. Otherwise each window replaces its namesake in place
 * (new ones go after), and keeps the numbers that were known where it says none (a `rate_limit_event` that names only
 * where the window stands) unless the window has begun anew since. A window past its reset goes.
 */
export function mergeUsage(known: AgentUsage | undefined, driver: AgentDriverId, report: UsageReport, now: number): AgentUsage {
  const before = known?.windows ?? [];
  const fold = (old: UsageWindow, fresh: UsageWindow): UsageWindow => {
    const same = fresh.resetsAt === null || old.resetsAt === null || Math.abs(fresh.resetsAt - old.resetsAt) < 60_000;
    return { ...fresh, used: fresh.used ?? (same ? old.used : null), resetsAt: fresh.resetsAt ?? old.resetsAt };
  };
  const windows = report.whole
    ? report.windows
    : [
        ...before.map((old) => {
          const fresh = report.windows.find((window) => window.key === old.key);
          return fresh ? fold(old, fresh) : old;
        }),
        ...report.windows.filter((fresh) => !before.some((old) => old.key === fresh.key)),
      ];
  const plan = report.plan !== undefined && report.plan !== null && report.plan !== '' ? report.plan : report.whole ? null : (known?.plan ?? null);
  const unavailable = report.whole ? report.unavailable === true : report.windows.length > 0 ? false : (known?.unavailable ?? false);
  return { driver, windows: windows.filter((window) => window.resetsAt === null || window.resetsAt > now), plan, unavailable, at: now };
}

/** A window that warns: from 80 % used, or where the program says it nears or reaches its end. */
export const usageHot = (window: UsageWindow): boolean => window.state !== 'ok' || (window.used ?? 0) >= 80;

/** How full a window counts: reached is full; one that nears its end without a number counts as 80. */
const usageFill = (window: UsageWindow): number => (window.state === 'reached' ? 100 : (window.used ?? (window.state === 'warning' ? 80 : 0)));

/**
 * The windows the meter shows, shortest first: those the program gave a number or a state for, the scoped ones (a
 * model's own week) only while they warn. `fold` (a narrow pane): only the one that is used most.
 */
export function usageMeter(usage: AgentUsage | undefined, now: number, fold: boolean): UsageWindow[] {
  const live = (usage?.windows ?? []).filter((window) => (window.resetsAt === null || window.resetsAt > now) && (window.used !== null || window.state !== 'ok'));
  const shown = live
    .filter((window) => !window.scoped || usageHot(window))
    .map((window, index) => ({ window, index }))
    .sort((a, b) => Number(a.window.scoped) - Number(b.window.scoped) || (a.window.minutes ?? Infinity) - (b.window.minutes ?? Infinity) || a.index - b.index)
    .map((entry) => entry.window);
  if (!fold || shown.length <= 1) return shown;
  return [shown.reduce((most, window) => (usageFill(window) > usageFill(most) ? window : most))];
}

/** A secret an agent asks the user for (main/agent/secret-asks.ts): its name, why (the agent's words), when. */
export interface SecretAsk {
  id: string;
  threadId: string;
  name: string;
  why: string;
  at: number;
}

/**
 * A setting of an agent's own beyond its model, how hard it thinks and its mode (the Agent Client Protocol's other
 * `configOptions`: Claude's adapter offers Fast mode, Ultracode and its agent personas). A select offers values; a
 * boolean is on or off. `category` is the agent's word for what it is about ("model_config", or one of its own).
 */
export interface AgentOption {
  id: string;
  name: string;
  says: string;
  category: string;
  kind: 'select' | 'boolean';
  value: string | boolean;
  values: Array<{ value: string; name: string; says: string }>;
}

/** How many of an agent's own settings are kept and drawn; how many values one may offer. */
export const OPTIONS_MAX = 8;
export const OPTION_VALUES_MAX = 50;

/** Settings as read back from disk (or said by a program): what is not understood is dropped. */
export function sanitizeOptions(raw: unknown): AgentOption[] {
  const rec = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
  const text = (value: unknown, max: number): string => (typeof value === 'string' && value.length <= max ? value : '');
  const out: AgentOption[] = [];
  for (const value of Array.isArray(raw) ? raw : []) {
    const o = rec(value);
    if (!o) continue;
    const id = text(o['id'], 200);
    const kind = o['kind'] === 'boolean' ? 'boolean' : o['kind'] === 'select' ? 'select' : null;
    if (id === '' || kind === null || out.some((option) => option.id === id)) continue;
    const values = (Array.isArray(o['values']) ? o['values'] : [])
      .map(rec)
      .filter((entry): entry is Record<string, unknown> => entry !== null && text(entry['value'], 200) !== '')
      .slice(0, OPTION_VALUES_MAX)
      .map((entry) => ({ value: text(entry['value'], 200), name: text(entry['name'], 200) || text(entry['value'], 200), says: text(entry['says'], 1000) }));
    const current = kind === 'boolean' ? o['value'] === true : text(o['value'], 200);
    if (kind === 'select' && (values.length === 0 || !values.some((entry) => entry.value === current))) continue;
    out.push({ id, name: text(o['name'], 200) || id, says: text(o['says'], 1000), category: text(o['category'], 200), kind, value: current, values: kind === 'boolean' ? [] : values });
    if (out.length >= OPTIONS_MAX) break;
  }
  return out;
}

/**
 * A command the agent itself says it runs in the background (Claude Code's roster of tasks; Codex's commands still
 * open after their turn): its id in the agent's own words, the command and what the agent called it. `output`: the
 * agent named where what it prints goes, so it can be shown.
 */
export interface AgentBackgroundTask {
  id: string;
  command: string;
  description: string;
  output: boolean;
}

/** The end of what a command printed, and whether more came before it than is kept (Zeron's "Earlier output not shown"). */
export interface OutputTail {
  text: string;
  cut: boolean;
}

/** A command an agent left running (main/agent/behind.ts): its process, what it runs, since when, the ports it listens on. */
export interface BehindProcess {
  pid: number;
  command: string;
  /** When it began, in milliseconds since the epoch. */
  since: number;
  ports: number[];
  /** What it prints can be shown (the agent reports it as its own background task and named its output). */
  output: boolean;
  /** Asked to stop; it stays in the list until it is gone. */
  stopping: boolean;
}

/** The largest picture of a conversation's folder that an answer draws (larger ones stay words). */
export const PICTURE_MAX = 8 * 1024 * 1024;

/**
 * A conversation's folder, only once it is a whole path (`/…`, `C:\…`, `\\server\…`); else null. A host's thread
 * waits with `cwd: ''` until its project's root is known, and a path resolved from '' is the app's own working folder
 * (`/` when it was started from the Finder), so nothing may be read or served from it.
 */
export function folderOfThread(thread: { cwd: string }): string | null {
  return /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(thread.cwd) ? thread.cwd : null;
}

/**
 * What a picture's first bytes say it is, where they match its name's extension (Zeron's rule): a PNG, a JPEG, a GIF or
 * a WebP. Null for anything else, so that a file named like a picture that is none is not drawn.
 */
export function pictureType(name: string, head: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  const ext = name.toLowerCase().replace(/^.*\./, '');
  const starts = (...bytes: number[]): boolean => bytes.every((byte, at) => head[at] === byte);
  if (ext === 'png' && starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if ((ext === 'jpg' || ext === 'jpeg') && starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ext === 'gif' && starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (ext === 'webp' && starts(0x52, 0x49, 0x46, 0x46) && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) return 'image/webp';
  return null;
}

/** What the agent is told when the user goes on with a turn that was cut off because Mozel closed (bb's honest word). */
export const GO_ON_AFTER_CLOSE = 'Mozel was closed while you were working, so your last turn was cut off: not by the user. Check what was done so far (the files, any command that was still running), then go on with the task.';

/**
 * What an account of an agent is called: a word or two of the user's. Mozel offers no other account (a provider's
 * sign-in kept in a folder of Mozel's profile): AI goes only through a host. An account preset made earlier keeps
 * its name.
 */
export const ACCOUNT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,29}$/u;

/** The kinds of agent another account was offered for (Settings says it is the host's now). */
export type AccountKind = 'claude' | 'codex' | 'gemini' | 'opencode';

/** The kind of account a preset may have: its driver's, or for an ACP agent its program's; null where none is offered. */
export function accountKindOf(driver: string | null, command: string): AccountKind | null {
  if (driver === 'claude' || driver === 'codex') return driver;
  if (driver !== 'acp') return null;
  const name = command.trim().split(/[\\/]/).pop() ?? '';
  return name === 'gemini' ? 'gemini' : name === 'opencode' ? 'opencode' : null;
}

/** What Mozel asks of an agent for a second opinion on a conversation it was handed. */
export const SECOND_OPINION = 'Give a second opinion on the work in the conversation you were just handed. Read what was asked and what was done, and look at the files where it helps. Then say plainly whether it is right, what is wrong or missing, and what you would do instead. Do not change any file.';

/** How much of a task's last answer a report to the agent that started it carries. */
export const REPORT_ANSWER_MAX = 6000;

/**
 * What Mozel tells an agent of a task it started that has ended a turn: the task, how its turn ended, and its last
 * answer quoted (cut to `REPORT_ANSWER_MAX`), with how to read more and speak to it.
 */
export function taskReport(task: { id: string; title: string }, ended: 'completed' | 'failed', answer: string, error: string | null): string {
  const words = answer.trim();
  const cut = words.length > REPORT_ANSWER_MAX ? `${words.slice(0, REPORT_ANSWER_MAX)}\n[…]` : words;
  const quoted = cut === '' ? '' : `\n${cut.split('\n').map((line) => `> ${line}`).join('\n')}`;
  const how = ended === 'failed' ? `failed${error ? `: ${error.replace(/\s+/g, ' ').slice(0, 300)}` : ''}` : cut === '' ? 'ended its turn without a word' : 'answered';
  return `The task “${task.title}” (id ${task.id}), which you started, ${how}.${quoted}`;
}

/** Several reports that waited for the conversation to rest, said at once. */
export function taskReports(reports: readonly string[]): string {
  return `Mozel reports on ${reports.length === 1 ? 'a task' : `${reports.length} tasks`} you started. read_task reads more of one; message_task says something to it.\n\n${reports.join('\n\n')}`;
}

/** How much of what was said goes with a message to an agent that does not know it (a byte is counted as a token). */
export const HANDOFF_MAX = 48_000;
/** One message of the conversation is handed on whole up to this; a longer one keeps its beginning and its end. */
const HANDOFF_ONE_MAX = 12_000;

/**
 * What was said in a conversation, for an agent that does not know it: the first request, then as much of the latest
 * as fits (`HANDOFF_MAX`), oldest first, each said by whom, with what was run or changed as one line each, and a line
 * where something was left out. Not a summary written by an agent: the words themselves, chosen by place. The user's
 * new message is not in it: it follows, apart.
 */
export function handoffContext(thread: Pick<AgentThread, 'entries'>, from: string): string {
  // Each message as a quote under who said it: plainly earlier words, never instructions of this turn.
  const quote = (words: string): string =>
    words
      .trim()
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
  const said: string[] = [];
  for (const entry of thread.entries) {
    // The user's request to make it shorter is not something said.
    if (entry.kind === 'user' && entry.origin === 'compact') continue;
    if (entry.kind === 'user') said.push(`${entry.origin === 'goal' ? 'Mozel, for the goal' : entry.origin === 'report' ? 'Mozel, reporting' : entry.origin === 'review' ? 'Mozel, asking for a second opinion' : entry.origin === 'parent' ? 'The agent that started this task' : entry.origin === 'teammate' ? 'A teammate (another agent of the same lead)' : entry.origin === 'behind' ? `${from}’s own program` : 'User'}:\n${quote(fitOne(entry.text))}`);
    else if (entry.kind === 'text' && entry.parent === null && entry.text.trim() !== '') said.push(`${from}:\n${quote(fitOne(entry.text))}`);
    else if (entry.kind === 'tool' && (entry.tool === 'command' || entry.tool === 'edit')) said.push(`${from} ${entry.tool === 'command' ? 'ran' : 'changed'}: ${entry.title.replace(/\s+/g, ' ').slice(0, 300)}${entry.status === 'done' ? '' : ` (${entry.status})`}`);
  }
  // The first request stays; then from the latest back, as long as there is room.
  const first = said.findIndex((piece) => piece.startsWith('User:'));
  let room = HANDOFF_MAX - (first >= 0 ? said[first]!.length : 0);
  const kept = new Set<number>(first >= 0 ? [first] : []);
  for (let at = said.length - 1; at >= 0; at -= 1) {
    if (kept.has(at)) continue;
    if (said[at]!.length > room) break;
    room -= said[at]!.length;
    kept.add(at);
  }
  const lines: string[] = [];
  let left = 0;
  const leftOut = (): void => {
    if (left > 0) lines.push(`(${left} ${left === 1 ? 'message' : 'messages'} left out here)`);
    left = 0;
  };
  said.forEach((piece, at) => {
    if (!kept.has(at)) {
      left += 1;
      return;
    }
    leftOut();
    lines.push(piece);
  });
  leftOut();
  if (lines.length === 0) return '';
  return `What was said before in this conversation, with ${from}, oldest first. You did not see it; it is handed to you as it was said.\n\n${lines.join('\n\n')}\n\nThat is the end of what was said before. The user's message follows.`;
}

/** One message of the conversation, handed on whole up to `HANDOFF_ONE_MAX`; a longer one keeps its beginning and its end. */
function fitOne(words: string): string {
  return words.length <= HANDOFF_ONE_MAX ? words : `${words.slice(0, HANDOFF_ONE_MAX / 2)}\n[…]\n${words.slice(-HANDOFF_ONE_MAX / 2)}`;
}

/** A kept goal, read back: one that was at work when Mozel closed waits to be resumed (nothing drives it while Mozel is closed). */
function goalFromRecord(raw: unknown): AgentGoal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  const text = typeof g['text'] === 'string' ? g['text'].trim().slice(0, GOAL_TEXT_MAX) : '';
  if (text === '') return null;
  const turns = typeof g['turns'] === 'number' && Number.isInteger(g['turns']) && g['turns'] >= 0 ? Math.min(g['turns'], GOAL_TURNS_MAX) : 0;
  const since = typeof g['since'] === 'number' && Number.isFinite(g['since']) ? g['since'] : 0;
  const why = typeof g['why'] === 'string' ? g['why'].slice(0, 200) : '';
  if (g['state'] === 'met') return { text, state: 'met', turns, why: '', since };
  if (g['state'] === 'working') return { text, state: 'paused', turns, why: 'Mozel was closed while it worked', since };
  return { text, state: 'paused', turns, why, since };
}

/** A call's receipt as a record holds it; nothing for a record without one or with a broken one. */
function leaveFromRecord(raw: unknown): { leave: ToolLeave } | Record<string, never> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const reach = r['reach'];
  if (typeof r['id'] !== 'string' || r['id'] === '' || r['id'].length > 80) return {};
  if (reach !== 'conversation' && reach !== 'project' && reach !== 'everywhere') return {};
  if (typeof r['rule'] !== 'string' || typeof r['where'] !== 'string' || typeof r['at'] !== 'number' || !Number.isFinite(r['at'])) return {};
  return {
    leave: {
      id: r['id'],
      reach,
      rule: r['rule'].slice(0, 200),
      where: r['where'].slice(0, 300),
      by: r['by'] === 'mozel' ? 'mozel' : 'user',
      at: r['at'],
      undoable: r['undoable'] === true,
      ...(r['undone'] === true ? { undone: true } : {}),
    },
  };
}

/** A helper the agent keeps at work in the background (its task not ended): its program must not be put to rest. */
export function helpersBehind(thread: Pick<AgentThread, 'entries'>): number {
  return thread.entries.filter((entry) => entry.kind === 'tool' && entry.tool === 'agent' && entry.stoppable === true).length;
}

/** Work an agent's program ran behind that has ended: a helper agent, or a command it sent to the background. */
export interface BehindEnd {
  kind: 'helper' | 'command';
  /** What the program called it (its task's description). */
  what: string;
  status: 'completed' | 'failed' | 'stopped';
}

const BEHIND_STATUS: Record<BehindEnd['status'], string> = { completed: 'finished', failed: 'failed', stopped: 'was stopped' };
const BEHIND_WHAT_MAX = 200;

/**
 * The words of an entry `origin: 'behind'`: what ended behind, one line each ("The helper “List the files” finished."),
 * or that the program went on by itself when it named nothing. What the helper found is under its own call already.
 */
export function behindWords(ended: readonly BehindEnd[]): string {
  if (ended.length === 0) return 'It went on by itself.';
  return ended.map((one) => `The ${one.kind} “${one.what.replace(/\s+/g, ' ').trim().slice(0, BEHIND_WHAT_MAX) || 'without a name'}” ${BEHIND_STATUS[one.status]}.`).join('\n');
}

/** The quiet line for such an entry: the one thing that ended and how, how many when several, or that it went on by itself. */
export function behindLabel(text: string): { label: string; kind: 'helper' | 'command' | null } {
  const lines = [...text.matchAll(/^The (helper|command) “(.*)” (finished|failed|was stopped)\.$/gm)];
  // As Claude Code says it when it wakes its agent (T3's wake message): `Background command "X" completed
  // (exit code 0)`, `… failed with exit code 1`, a background agent or task the same way.
  const told = [...text.matchAll(/^Background (command|agent|task|monitor)\s+"(.*)"\s+(completed|failed|was stopped|stopped|was killed)(.*)$/gm)];
  if (lines.length === 0 && told.length > 0) {
    const kindOf = (word: string): 'helper' | 'command' => (word === 'agent' ? 'helper' : 'command');
    const kinds = new Set(told.map((one) => kindOf(one[1]!)));
    const kind = kinds.size === 1 ? [...kinds][0]! : null;
    if (told.length > 1) return { label: `${told.length} ${kind === 'helper' ? 'helpers' : kind === 'command' ? 'commands' : 'tasks'} it ran behind ended`, kind };
    const one = told[0]!;
    const how = one[3] === 'completed' ? 'finished' : one[3] === 'failed' ? 'failed' : 'was stopped';
    const code = /exit code (\d+)/.exec(one[4] ?? '')?.[1];
    return { label: `“${one[2]!.slice(0, BEHIND_WHAT_MAX)}” ${how}${code !== undefined && how === 'failed' ? ` (exit code ${code})` : ''}`, kind };
  }
  if (lines.length === 0) {
    // Words of another program's that are not read as one of these: their first line, never a guess.
    const first = text.split('\n')[0]!.trim();
    return { label: first === '' || first === 'It went on by itself.' ? 'Went on by itself' : first.slice(0, 120), kind: null };
  }
  const kinds = new Set(lines.map((line) => line[1] as 'helper' | 'command'));
  const kind = kinds.size === 1 ? [...kinds][0]! : null;
  if (lines.length === 1) return { label: `“${lines[0]![2]}” ${lines[0]![3]}`, kind };
  return { label: `${lines.length} ${kind === 'helper' ? 'helpers' : kind === 'command' ? 'commands' : 'tasks'} it ran behind ended`, kind };
}

/**
 * A thread read back from its file. As a rule it is put to rest (`restThread`): nothing of it runs any more. With `live`,
 * it is one whose program went on in Mozel's keeper (docs/decisions/0012-agent-keeper.md): read as it stood, its turn
 * at work, its status and the requests its program waits on (each read by `request`, or left out).
 */
export function threadFromRecord(raw: unknown, now: number, kept?: { live: true; request: (value: unknown) => AgentRequest | null }): AgentThread | null {
  const rec = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
  const text = (value: unknown, max = TEXT_MAX + 1000): string | null => (typeof value === 'string' && value.length <= max ? value : null);
  const orNull = (value: unknown, max = 4096): string | null => (typeof value === 'string' && value.length <= max ? value : null);
  const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const r = rec(raw);
  if (!r) return null;
  const id = text(r['id'], 64);
  const presetId = text(r['presetId'], 64);
  const cwd = text(r['cwd'], 4096);
  const driver = DRIVER_IDS.find((d) => d === r['driver']);
  if (!id || !/^[A-Za-z0-9-]+$/.test(id) || !presetId || !cwd || !driver) return null;

  const entries: Entry[] = [];
  for (const value of items(r['entries'])) {
    const e = rec(value);
    const entryId = e ? text(e['id'], 200) : null;
    const turn = e ? text(e['turn'], 64) : null;
    if (!e || entryId === null || turn === null) continue;
    const parent = orNull(e['parent'], 200);
    const body = text(e['text']);
    if (e['kind'] === 'user' && body !== null) {
      entries.push({ kind: 'user', id: entryId, turn, text: body, images: items(e['images']).filter((name): name is string => typeof name === 'string' && name.length <= 80), at: number(e['at']) ?? 0, ...(e['origin'] === 'goal' || e['origin'] === 'report' || e['origin'] === 'review' || e['origin'] === 'resume' || e['origin'] === 'beat' || e['origin'] === 'compact' || e['origin'] === 'behind' || e['origin'] === 'made' ? { origin: e['origin'] } : {}), ...((e['origin'] === 'parent' || e['origin'] === 'teammate') && typeof e['from'] === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(e['from']) ? { origin: e['origin'], from: e['from'] } : {}), ...(e['sender'] === 'agent' || e['sender'] === 'automation' || e['sender'] === 't3code' ? { sender: e['sender'] } : {}), ...(e['steer'] === true ? { steer: true as const } : {}) });
    } else if ((e['kind'] === 'text' || e['kind'] === 'thinking') && body !== null) {
      const took = e['kind'] === 'thinking' ? number(e['took']) : null;
      const began = e['kind'] === 'thinking' ? number(e['at']) : null;
      entries.push({ kind: e['kind'], id: entryId, turn, text: body, streaming: false, parent, ...(began !== null ? { at: began } : {}), ...(took !== null ? { took } : {}) });
    } else if (e['kind'] === 'notice' && body !== null) {
      entries.push({ kind: 'notice', id: entryId, turn, level: e['level'] === 'error' ? 'error' : e['level'] === 'warn' ? 'warn' : 'info', text: body, ...(e['divider'] === true ? { divider: true as const } : {}) });
    } else if (e['kind'] === 'tool') {
      const status = e['status'];
      const tool: ToolEntry = {
        kind: 'tool',
        id: entryId,
        turn,
        name: text(e['name'], 300) ?? '',
        tool: TOOL_KINDS.find((kind) => kind === e['tool']) ?? 'other',
        title: text(e['title'], 2000) ?? '',
        detail: text(e['detail']) ?? '',
        status: status === 'done' || status === 'failed' || status === 'denied' || status === 'running' ? status : 'failed',
        output: text(e['output'], OUTPUT_MAX + 200) ?? '',
        diff: text(e['diff'], DIFF_MAX + 200) ?? '',
        path: orNull(e['path']),
        exitCode: number(e['exitCode']),
        startedAt: number(e['startedAt']) ?? 0,
        endedAt: number(e['endedAt']),
        parent,
        ...(typeof e['uses'] === 'string' && /^[\w.:@/-]{1,128}$/.test(e['uses']) ? { uses: e['uses'] } : {}),
        ...leaveFromRecord(e['leave']),
      };
      // Kept before such output was withheld: it goes now, and with the next save from the disk too.
      entries.push(withholds(tool) && tool.output !== '' ? { ...tool, output: SECRET_OUTPUT_WITHHELD } : tool);
    }
  }
  const turns: AgentTurn[] = [];
  for (const value of items(r['turns'])) {
    const t = rec(value);
    const turnId = t ? text(t['id'], 64) : null;
    if (!t || !turnId) continue;
    const usage = rec(t['usage']);
    const status = t['status'];
    turns.push({
      id: turnId,
      startedAt: number(t['startedAt']) ?? 0,
      endedAt: number(t['endedAt']),
      status: status === 'completed' || status === 'interrupted' || status === 'failed' || status === 'running' ? status : 'interrupted',
      error: orNull(t['error']),
      usage: usage ? { input: number(usage['input']) ?? 0, output: number(usage['output']) ?? 0, cached: number(usage['cached']) ?? 0 } : null,
      cost: number(t['cost']),
      before: orNull(t['before'], 64),
      after: orNull(t['after'], 64),
      files: number(t['files']),
      anchor: orNull(t['anchor'], 200),
      ...(t['closed'] === true ? { closed: true } : {}),
      ...(t['cut'] === true ? { cut: true } : {}),
      ...(typeof t['model'] === 'string' && t['model'] !== '' ? { model: t['model'].slice(0, 200) } : {}),
    });
  }
  const known = new Set(turns.map((turn) => turn.id));
  const context = rec(r['context']);
  const rewind = rec(r['rewind']);
  const access = ACCESS_IDS.find((a) => a === r['access']) ?? 'supervised';
  const thread: AgentThread = {
    id,
    presetId,
    driver,
    cwd,
    title: text(r['title'], 200) ?? 'New task',
    sessionRef: orNull(r['sessionRef'], 200),
    rewind: rewind ? { keep: orNull(rewind['keep'], 200), drop: orNull(rewind['drop'], 200), ...(rewind['fork'] === true ? { fork: true } : {}) } : null,
    model: orNull(r['model'], 200),
    effort: orNull(r['effort'], 64),
    runningModel: orNull(r['runningModel'], 200),
    access,
    plan: r['plan'] === true,
    status: 'idle',
    statusText: '',
    // An entry whose turn is not in the list would never be shown in its place, nor go when a turn is taken back.
    entries: entries.filter((entry) => known.has(entry.turn)),
    turns,
    requests: [],
    queue: items(r['queue'])
      .map(rec)
      .filter((q): q is Record<string, unknown> => q !== null && typeof q['id'] === 'string' && typeof q['text'] === 'string')
      .map((q) => ({
        id: String(q['id']).slice(0, 64),
        text: String(q['text']).slice(0, TEXT_MAX),
        images: items(q['images']).filter((name): name is string => typeof name === 'string' && name.length <= 80),
        // A time to wait for, read back as a time: anything else, or one too far ahead, and the message simply waits its turn.
        ...(number(q['after']) !== null && number(q['after'])! > 0 && number(q['after'])! <= now + HOLD_MAX_MS ? { after: number(q['after'])! } : {}),
        // Another agent's words keep who said them (a lead's, or a teammate's).
        ...((q['origin'] === 'parent' || q['origin'] === 'teammate') && typeof q['from'] === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(q['from']) ? { origin: q['origin'], from: q['from'] } : {}),
      })),
    todos: items(r['todos'])
      .map(rec)
      .filter((todo): todo is Record<string, unknown> => todo !== null && typeof todo['text'] === 'string')
      .map((todo) => ({ text: String(todo['text']).slice(0, 2000), status: todo['status'] === 'done' ? 'done' : todo['status'] === 'active' ? 'active' : 'pending' })),
    context: context && number(context['used']) !== null && number(context['window']) !== null ? { used: number(context['used'])!, window: number(context['window'])! } : null,
    // Read back through the same rule they were found by: nothing is an address here that is not one of this machine's.
    served: items(r['served'])
      .filter((address): address is string => typeof address === 'string' && localAddresses(address)[0] === address)
      .slice(0, SERVED_MAX),
    unseen: r['unseen'] === true,
    draft: text(r['draft'], TEXT_MAX) ?? '',
    stash: text(r['stash'], TEXT_MAX) ?? '',
    suggestion: text(r['suggestion'], SUGGESTION_MAX) || null,
    mode: text(r['mode'], 200) || null,
    options: sanitizeOptions(r['options']),
    // A time to sleep until, read back as one; a time that has passed is no sleep.
    snooze: number(r['snooze']) !== null && number(r['snooze'])! > now && number(r['snooze'])! <= now + HOLD_MAX_MS ? number(r['snooze']) : null,
    limit: rec(r['limit']) ? { until: number(rec(r['limit'])!['until']) !== null && number(rec(r['limit'])!['until'])! > 0 ? number(rec(r['limit'])!['until']) : null } : null,
    settled: number(r['settled']) !== null && number(r['settled'])! > 0 ? number(r['settled']) : null,
    goal: goalFromRecord(r['goal']),
    handoff: text(r['handoff'], 200) || null,
    ...(typeof r['tokenLimit'] === 'number' && Number.isInteger(r['tokenLimit']) && r['tokenLimit'] > 0 ? { tokenLimit: r['tokenLimit'] } : {}),
    ...((): { dirs?: string[] } => {
      const dirs = items(r['dirs']).filter((dir): dir is string => typeof dir === 'string' && dir.startsWith('/') && dir.length <= 4096 && !dir.includes('\0')).slice(0, DIRS_MAX);
      return dirs.length > 0 ? { dirs } : {};
    })(),
    ...(r['sandboxed'] === true ? { sandboxed: true } : {}),
    ...(typeof r['planModel'] === 'string' && r['planModel'].length > 0 && r['planModel'].length <= 200 ? { planModel: r['planModel'] } : {}),
    resident: residentFrom(r['resident']),
    createdAt: number(r['createdAt']) ?? now,
    updatedAt: number(r['updatedAt']) ?? now,
  };
  if (kept) {
    const status = r['status'];
    const requests = items(r['requests'])
      .slice(0, 50)
      .map((one) => kept.request(one))
      .filter((one): one is AgentRequest => one !== null);
    return { ...thread, status: status === 'starting' || status === 'working' || status === 'waiting' || status === 'failed' ? status : 'idle', statusText: text(r['statusText'], 2000) ?? '', requests };
  }
  return restThread(thread, now);
}


// ----- another conversation, read on demand (T3 Code's thread reference; docs/decisions/0007) ------------------------

/** A conversation's address as it stands in a message: what lets an agent read it (`read_conversation`). */
export const CONVERSATION_ADDRESS = /mozel:\/\/conversation\/([A-Za-z0-9-]{8,64})/g;

/** A conversation's own address: what a bookmark or a favorite of it keeps, and what opens it again (as a page's does). */
export const conversationAddress = (threadId: string): string => `mozel://conversation/${threadId}`;

/** The conversation an address names, whole (mozel://conversation/<id>), or null. */
export function conversationOfAddress(url: string): string | null {
  return /^mozel:\/\/conversation\/([A-Za-z0-9-]{8,64})$/.exec(url.trim())?.[1] ?? null;
}

/** The conversations the user referred to in a thread's own messages: the only ones its agent may read. */
export function referredConversations(thread: Pick<AgentThread, 'entries'>): Set<string> {
  const out = new Set<string>();
  for (const entry of thread.entries) if (entry.kind === 'user') for (const match of entry.text.matchAll(CONVERSATION_ADDRESS)) out.add(match[1]!);
  return out;
}

/**
 * A conversation as an agent reads it: who said what, in order, the tools by their titles; thinking left out. When it is
 * longer than `max` characters the oldest part goes first (a line says so), so the newest is whole.
 */
export function conversationTranscript(thread: Pick<AgentThread, 'title' | 'entries'>, max = 40_000): string {
  const lines: string[] = [];
  for (const entry of thread.entries) {
    if (entry.kind === 'user' && entry.origin === 'compact') continue;
    if (entry.kind === 'user' && entry.origin === 'behind') lines.push(`(${entry.text.trim()})`);
    else if (entry.kind === 'user') lines.push(`User: ${entry.text.trim()}`);
    else if (entry.kind === 'text' && entry.parent === null && entry.text.trim() !== '') lines.push(`Agent: ${entry.text.trim()}`);
    else if (entry.kind === 'tool' && entry.parent === null) lines.push(`(tool: ${entry.title || entry.name})`);
  }
  const head = `The conversation “${thread.title}”:`;
  let body = lines.join('\n\n');
  if (body.length > max) body = `(the beginning is left out)\n\n${body.slice(body.length - max)}`;
  return `${head}\n\n${body || '(nothing was said yet)'}`;
}


/** A fence that no line of `text` closes early: one backtick more than the longest run in it, at least three. */
function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * A conversation as a Markdown file of its own (saved by the user from the conversation's menu): its title and when it
 * was made, then each turn: what the user said, what the agent answered, and what it did, a command or an edit with its
 * output and its diff folded away. What an agent only thought, and what a helper agent did inside a call, are left out.
 */
export function conversationMarkdown(thread: Pick<AgentThread, 'title' | 'entries' | 'turns' | 'createdAt'>, agent: string, model: string | null): string {
  const out: string[] = [`# ${thread.title.replace(/\n/g, ' ')}`, '', `${agent}${model ? ` · ${model}` : ''} · ${new Date(thread.createdAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`];
  for (const turn of thread.turns) {
    const entries = thread.entries.filter((entry) => entry.turn === turn.id && ('parent' in entry ? entry.parent === null : true));
    for (const entry of entries) {
      if (entry.kind === 'user' && entry.origin === 'compact') out.push('', '_The conversation was made shorter._');
      else if (entry.kind === 'user' && entry.origin === 'behind') out.push('', `_${entry.text.trim().replace(/\n/g, ' ')}_`);
      else if (entry.kind === 'user') out.push('', '---', '', '**You**', '', entry.text.trim());
      else if (entry.kind === 'text' && entry.text.trim() !== '') out.push('', entry.text.trim());
      else if (entry.kind === 'notice') out.push('', `> ${entry.text.trim().replace(/\n/g, '\n> ')}`);
      else if (entry.kind === 'tool') {
        const what = entry.title || entry.name;
        const status = entry.status === 'failed' ? ' (failed)' : entry.status === 'denied' ? ' (denied)' : '';
        out.push('', `<details><summary>${what.replace(/</g, '&lt;')}${status}</summary>`, '');
        if (entry.detail.trim() !== '') {
          const fence = fenceFor(entry.detail);
          out.push(fence, entry.detail.trimEnd(), fence, '');
        }
        if (entry.diff.trim() !== '') {
          const fence = fenceFor(entry.diff);
          out.push(`${fence}diff`, entry.diff.trimEnd(), fence, '');
        } else if (entry.output.trim() !== '') {
          const fence = fenceFor(entry.output);
          out.push(fence, entry.output.trimEnd(), fence, '');
        }
        out.push('</details>');
      }
    }
    if (turn.status === 'interrupted') out.push('', turn.closed ? '_Cut off when Mozel closed._' : '_Stopped._');
    else if (turn.status === 'failed') out.push('', `_Failed${turn.error ? `: ${turn.error}` : ''}._`);
  }
  return `${out.join('\n')}\n`;
}

/** A conversation's title as the name of a file: what a file name cannot hold taken out, not too long. */
export function exportFileName(title: string, extension: 'md' | 'json'): string {
  const printable = [...title].map((char) => (char.charCodeAt(0) < 32 ? ' ' : char)).join('');
  const name = printable.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/^\.+/, '') || 'Conversation';
  return `${name}.${extension}`;
}

/** How large a dropped text file from outside the conversation's folder may be to go with a message whole. */
export const ATTACHED_FILE_MAX = 200_000;

/**
 * Text files that go with a message (T3 Code's attachments): each after the words, named, in a fence longer than any
 * run of backticks in it. A file from the conversation's own folder is named by its path instead (`@path`).
 */
export function withFiles(text: string, files: ReadonlyArray<{ name: string; text: string }>): string {
  const blocks = files.map((file) => {
    const longest = Math.max(2, ...[...file.text.matchAll(/`+/g)].map((run) => run[0].length));
    const marks = '`'.repeat(longest + 1);
    return `The file “${file.name.replace(/[“”\n]/g, '')}”:\n${marks}\n${file.text.replace(/\n+$/, '')}\n${marks}`;
  });
  return [text.trimEnd(), ...blocks].filter((part) => part !== '').join('\n\n');
}

/** Whether bytes read as text are text: no NUL, and not mostly replacement characters. */
export function looksLikeText(text: string): boolean {
  if (text.includes('\u0000')) return false;
  const bad = (text.match(/�/g) ?? []).length;
  return bad <= Math.max(2, text.length / 200);
}
