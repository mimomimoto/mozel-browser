// A host of coding-agent conversations: a program of the user's own, on this machine, that makes,
// runs, answers and keeps threads, which Mozel shows in its own window and acts on with the host's own commands. T3 Code
// is the first (docs/decisions/0014-t3-code.md, 0015); Orca follows, as an adapter of this one interface,
// so that the window, the sidebar's rows, the intercept and Settings know hosts, never one host. Pure: the shapes alone.
//
// Names. A host's conversation is named in Mozel `<hostId>-<the host's own id, written>`: letters, digits and `-` as
// they are, any other character as `_` and its UTF-8 bytes in hex (`_` itself is `_5f`). Reversible; a UUID stays as
// it is. T3's threads keep their `t3-…` names under this rule, so nothing stored changes.

import type { AgentAccess, AgentAnswer, AgentCapabilities, AgentCatalog, AgentEvent, AgentProviderChoices, AgentThread, AgentUsage, ThreadSummary } from './agent.ts';
import type { HostTokens } from './host-usage.ts';
import type { HostModelCatalog } from './mozel-ai.ts';
import type { Task } from './tasks.ts';
import { QUICK_CHAT_TAG, quickChatMessage } from './quick-chat.ts';

/** The hosts Mozel knows of, by the prefix their conversations carry. An adapter exists for `t3` (main/t3/link.ts). */
export const HOST_IDS = ['t3', 'orca'] as const;
export type AgentHostId = (typeof HOST_IDS)[number];

/** What is said of a host wherever it is named, with the mark its own app ships (assets/hosts/, see its NOTICE). */
export const HOST_INFO: Readonly<Record<AgentHostId, { name: string; mark: string; conversation: string; conversations: string }>> = {
  t3: { name: 'T3 Code', mark: 't3.png', conversation: 'thread', conversations: 'threads' },
  orca: { name: 'Orca', mark: 'orca.png', conversation: 'chat', conversations: 'chats' },
};

/**
 * What a host calls one of its conversations, in its own app's words (T3 Code: a thread; Orca: a chat), for every
 * string that names one: a surface of one host's never borrows another host's word. Mozel's own word, "conversation",
 * for anything not a host's.
 */
export function conversationWord(hostId: AgentHostId | null, count = 1): string {
  if (hostId === null) return count === 1 ? 'conversation' : 'conversations';
  return count === 1 ? HOST_INFO[hostId].conversation : HOST_INFO[hostId].conversations;
}

export const isHostId = (value: string): value is AgentHostId => (HOST_IDS as ReadonlyArray<string>).includes(value);

/** A host's own id as Mozel writes it (letters, digits and `-` kept; the rest as `_xx` bytes). */
export const writtenId = (own: string): string =>
  Array.from(own, (char) => (/[A-Za-z0-9-]/.test(char) ? char : Array.from(new TextEncoder().encode(char), (byte) => `_${byte.toString(16).padStart(2, '0')}`).join(''))).join('');

/** Mozel's ids are 64 characters at most, a host's prefix included (`[A-Za-z0-9_-]`; `t3-` leaves 61). */
const WRITTEN = /^[A-Za-z0-9_-]{1,61}$/;
const CONVERSATION_ID_MAX = 64;

/** The own id a written one came from; null when it was not written by the rule above. */
export function ownIdOf(written: string): string | null {
  if (!WRITTEN.test(written)) return null;
  try {
    const own = decodeURIComponent(written.replace(/_/g, '%'));
    return writtenId(own) === written ? own : null;
  } catch {
    return null;
  }
}

/** The conversation's id in Mozel for a host's own id. */
export const conversationIdOf = (hostId: AgentHostId, own: string): string => `${hostId}-${writtenId(own)}`;

/** Which host a conversation's id names, and the host's own id in it; null for a conversation of Mozel's own. */
export function hostOfConversation(conversationId: string): { hostId: AgentHostId; own: string } | null {
  const dash = conversationId.indexOf('-');
  if (dash <= 0 || conversationId.length > CONVERSATION_ID_MAX) return null;
  const hostId = conversationId.slice(0, dash);
  if (!isHostId(hostId)) return null;
  const own = ownIdOf(conversationId.slice(dash + 1));
  return own === null ? null : { hostId, own };
}

export const isHostConversation = (conversationId: string): boolean => hostOfConversation(conversationId) !== null;

// ----- what Settings shows ---------------------------------------------------------------------------

export type AgentHostStateKind = 'off' | 'not-running' | 'needs-pairing' | 'connecting' | 'connected' | 'protocol' | 'error';

/** The link to a host as Settings › Agents shows it. */
export interface AgentHostState {
  kind: AgentHostStateKind;
  /** Where the host listens, when it was found. */
  origin: string | null;
  /** The host's version, as it says. */
  version: string | null;
  /** The machine's name in the host, where it has one. */
  label: string | null;
  projects: number;
  threads: number;
  /** In words, for the row: why it is not connected, or what was refused. */
  said: string;
  /** The scopes the host granted (where it has scopes); what `scopesAsked` names and this lacks needs a new pairing. */
  scopes: string[];
  /** What Settings says of the link beyond its state, always (a host whose door is open to every program on this Mac says so). */
  notice?: string;
}

/** One scope a host is asked for, in Settings' words. */
export interface HostScope {
  scope: string;
  name: string;
  says: string;
}

/** What a host can do, so that the window offers only that (a verb a host lacks is not drawn). */
export interface AgentHostCapabilities {
  /**
   * How Mozel is let in: a pairing link pasted once (T3), a code shown by the host and typed here (Orca), the host's
   * own password where it has one (a door open on this Mac until a password is set), or nothing but the
   * host running.
   */
  pairing: 'link' | 'code' | 'password' | 'none';
  /** The host has scopes a credential is granted (shown scope by scope). */
  scopes: boolean;
  /** A message may wait after the run at work (a queue). */
  queue: boolean;
  /** A message may go into the run at work. */
  steer: boolean;
  /** Threads stand in projects of the host's own, each with a root folder. */
  projects: boolean;
  /** A thread without a project (a quick chat, a page's question). */
  scratch: boolean;
  /** The host makes a worktree for a thread when asked. */
  worktree: boolean;
  settle: boolean;
  snooze: boolean;
  pin: boolean;
  archive: boolean;
  delete: boolean;
  fork: boolean;
  markUnread: boolean;
  rename: boolean;
  /** The host settles a thread by itself as its settings say, and lets a thread opt out. */
  autoSettle: boolean;
  /** A plan mode of the host's own (a plan is proposed and built on the user's word). */
  plan: boolean;
  model: boolean;
  effort: boolean;
  /** An access level per thread (ask / supervised / full) the host names. */
  access: boolean;
  /** The host searches what was said in its threads. */
  search: boolean;
  /** The host has its own app this machine can open (Settings' "Open <host>"). */
  openApp: boolean;
}

/**
 * How a host is paired, in its own words: the hint under the field, the field's placeholder, the steps to the code in
 * the host's own app (each names what to press there), and what the one-press pairing does where there is one.
 */
export interface PairingWords {
  hint: string;
  placeholder: string;
  steps?: string[];
  quick?: string | null;
}

/** A host's card for Settings: its state, with what is fixed about the host. */
export interface AgentHostCard extends AgentHostState {
  hostId: AgentHostId;
  name: string;
  /** The host's own mark as a `data:image/png` of 32 × 32 (assets/hosts/), null where the file could not be read. */
  mark: string | null;
  enabled: boolean;
  capabilities: AgentHostCapabilities;
  scopesAsked: HostScope[];
  /** How to pair, in the host's own words (where the link or code is found); empty where nothing is pasted. */
  pairingHint: string;
  pairingPlaceholder: string;
  /** Where the code or link is found in the host, step by step in the host's own words (Settings shows them as a list). */
  pairingSteps: string[];
  /** What the one-press pairing does, where the host offers one on this Mac (T3 Code's own `t3` command); null where not. */
  pairQuick: string | null;
  /** The root folders of its projects (its "no project" and the archived left out): the folders the sidebar shows under its mark. */
  roots: string[];
  /** Each of those projects' names as this host has them, by root: the head of the project in this host's section. */
  titles?: Record<string, string>;
}

// ----- the host's projects and threads ------------------------------------------------------------------

/** A project of the host's: its id, name, root folder and picture, as the host has them. */
export interface HostProject {
  id: string;
  title: string;
  root: string;
  /** The host's own picture of the project: an icon it chose or the user gave, or the site's favicon path. */
  icon: { kind: 'lucide' | 'emoji' | 'monogram'; value: string; colour: string | null } | null;
  favicon: string | null;
  pinned: boolean;
  archived: boolean;
  updatedAt: number;
  /** The model a new thread of the project starts on, where the project names one (the host's own record). */
  defaultModel: Record<string, unknown> | null;
}

/** One thread of a host's list, as Mozel reads it: the facts a row, a summary and a task's facts are drawn from. */
/**
 * A followed conversation's status while its host waits on work after its run ended (`HostLine.held`): the event that
 * makes the thread work with those words, or rest again when the wait is over (only a working status Mozel set this
 * way is undone: `was` is what it set last). Null when nothing is to change, or while a turn runs or the user is asked.
 */
export function heldStatus(thread: Pick<AgentThread, 'status' | 'statusText' | 'turns'>, held: string | null, was: string | null): AgentEvent | null {
  if (thread.turns.at(-1)?.status === 'running' || thread.status === 'waiting' || thread.status === 'starting') return null;
  if (held) return thread.status === 'working' && thread.statusText === held ? null : thread.status === 'idle' || thread.status === 'working' ? { type: 'status', status: 'working', text: held } : null;
  return was !== null && thread.status === 'working' ? { type: 'status', status: 'idle' } : null;
}

/** A page an agent showed through its host (T3's html_render), linked from the conversation as `mozel-frame:<its id there>`. */
export const FRAME_SCHEME = 'mozel-frame:';
export const FRAME_ID = /^[a-z0-9_-]{1,128}$/i;

/** One limit of a provider's plan: a session's (five hours), the week's, a month's; how much of it is used, when it resets. */
export interface HostLimit {
  kind: 'session' | 'weekly' | 'monthly' | 'other';
  label: string;
  usedPercent: number;
  resetsAt: number | null;
}

export interface HostLimits {
  windows: HostLimit[];
  /** When the host last read them. */
  checkedAt: number | null;
}

/**
 * T3's `usageLimits` of a provider (contracts' ServerProviderUsageLimits) as Mozel's limits: the windows that apply to the
 * model in use (a window that names models applies to those alone), at most eight; null when there are none or the host
 * says they cannot be read.
 */
export function limitsOfT3(raw: unknown, model: string | null): HostLimits | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r['unavailable']) return null;
  const windows = (Array.isArray(r['windows']) ? (r['windows'] as unknown[]) : []).flatMap((one): HostLimit[] => {
    if (!one || typeof one !== 'object') return [];
    const w = one as Record<string, unknown>;
    const used = typeof w['usedPercent'] === 'number' && Number.isFinite(w['usedPercent']) ? Math.min(100, Math.max(0, w['usedPercent'])) : null;
    const kind = w['kind'] === 'session' || w['kind'] === 'weekly' || w['kind'] === 'monthly' ? w['kind'] : 'other';
    const models = Array.isArray(w['modelIds']) ? (w['modelIds'] as unknown[]).filter((id): id is string => typeof id === 'string') : [];
    if (used === null || (models.length > 0 && (model === null || !models.includes(model)))) return [];
    const resets = typeof w['resetsAt'] === 'string' ? Date.parse(w['resetsAt']) : NaN;
    return [{ kind, label: typeof w['label'] === 'string' && w['label'] !== '' ? w['label'].slice(0, 60) : kind, usedPercent: used, resetsAt: Number.isFinite(resets) ? resets : null }];
  });
  if (windows.length === 0) return null;
  const checked = typeof r['checkedAt'] === 'string' ? Date.parse(r['checkedAt']) : NaN;
  return { windows: windows.slice(0, 8), checkedAt: Number.isFinite(checked) ? checked : null };
}

export interface HostLine {
  /** The host's own id. */
  id: string;
  /** Its conversation's id in Mozel (`<hostId>-…`). */
  threadId: string;
  projectId: string;
  title: string;
  /** The agent's program in the host, as the host names it (T3's instance, Orca's agent id: `claude`, `codex`, …). */
  providerInstanceId: string;
  /** The agent's name as the host says it (Orca's agent id, `claude`); absent where the instance id is the name (T3). */
  agentName?: string;
  /** The model chosen for it, as the host reports it. */
  model: string | null;
  /** The model its runtime says it runs where the host tells the two apart. */
  runtimeModel?: string | null;
  /** Whether a run is at work now, as the host says (a sidebar arranged by host reads it); absent: read `activity`. */
  working?: boolean;
  /**
   * What the host still waits on after a run ended, in words ("Waiting on a subagent", "Background work running"): a
   * sub-agent, a background command the agent waits on, a monitor. Such a conversation is at work, as the host's own
   * client shows it. Absent or null: nothing.
   */
  held?: string | null;
  runtimeMode: string;
  interactionMode: string;
  branch: string | null;
  worktreePath: string | null;
  status: string;
  activity: string | null;
  pending: { id: string; kind: string; blocking: boolean; at: number } | null;
  lastError: string | null;
  lastSaid: string;
  workingSince: number | null;
  lastRunEnded: number | null;
  /** The host's latest run, where it names one (T3's `latestRunId`, begun at `latestRunStartedAt`): the dashboard's turns. */
  latestRun?: { id: string; at: number } | null;
  lastVisited: number | null;
  settled: number | null;
  snoozedUntil: number | null;
  archived: boolean;
  deleted: boolean;
  limitedUntil: number | null;
  planWaits: boolean;
  pinned: boolean;
  /** The host's order among the pinned threads (a fractional key), where it gave one. */
  pinOrder: string | null;
  /** Whether the host settles it by itself as its settings say; "Never" is false. */
  autoSettle: boolean;
  /** The host's tags of the thread, as it names them. */
  tags: string[];
  /** The pull request the host linked to it, where one is: its number and its address. */
  pullRequest: { number: number | null; url: string | null; state: string | null } | null;
  /**
   * The thread's pull request as the host links it (T3 Code's `linkedPullRequest`, with the snapshot it keeps fresh of the
   * host's state), as it came: shared/t3-pull.ts reads it. Absent where the host has none.
   */
  pullLink?: unknown;
  /**
   * The conversation it is a sub-agent of (its id in Mozel), where the host says so (T3 Code's `lineage`:
   * `relationshipToParent: subagent`). T3 keeps such threads out of its lists and inside their parent's view; Mozel
   * nests them under their lead.
   */
  subagentOf?: string;
  /**
   * A sub-agent's: it is a conversation of its own, not only a helper on its lead's run. T3 Code: a
   * child that can be sent messages (`creationSource` other than `provider`: its `delegate_task`, T3's
   * `isProviderNativeSubagentThread` false), or one the user wrote in. Absent: a helper, whose work is its lead's.
   */
  subagentOwn?: true;
  createdAt: number;
  updatedAt: number;
}

/** A snooze the host offers now: its own preset, as a menu row. */
export interface HostSnoozeTime {
  id: string;
  label: string;
  when: string;
  until: number;
}

/** What a new thread is begun with (the one call every start goes through). */
export interface HostLaunchOptions {
  /** The host's project; else the project of this folder (one the host knows); neither: the host's own "no project". */
  projectId?: string;
  root?: string;
  text: string;
  /** The host's message context records, as its own composer sends them. */
  context?: unknown;
  /** Pictures, each kept by the host as its attachment first; a `source` makes one a window's snapshot where the host has the idea. */
  images?: ReadonlyArray<{ mediaType: string; data: string; name?: string; source?: Record<string, unknown> }>;
  /** The thread's title; the host names it from the words itself only when `generateTitle` says so. */
  title?: string;
  generateTitle?: boolean;
  /** The agent's instance in the host (T3's `claudeAgent`, `codex`; Orca's agent id). */
  instanceId?: string;
  model?: string | null;
  /** The model's effort, where the host's provider has one for it (T3's `effort` / `reasoningEffort` option); null or absent: the model's own. */
  effort?: string | null;
  access?: AgentAccess;
  plan?: boolean;
  /** The project's own root, a worktree the host makes from a ref (`HEAD` for none), or a folder it already has. */
  workspace?: { type: 'root'; branch?: string } | { type: 'worktree'; baseRef?: string; branch?: string } | { type: 'existing_worktree'; worktreePath: string };
  creationSource?: 'web' | 'mcp';
  /** The host's tags set on the thread once it stands. */
  tags?: string[];
}

/**
 * A quick chat is a clean chat: in the host's own "No project" (T3 Code gives each such thread a new, empty folder of
 * its own under its home), never a project and never the user's home, and on the host's most restrictive access that
 * still answers: every command and every file change waits for the user's approval in the chat (T3's
 * `approval-required`).
 */
export const QUICK_CHAT_ACCESS: AgentAccess = 'supervised';

/**
 * The launch of a quick chat's first message: no project, no folder of the user's, the host's own root workspace,
 * Supervised; tagged as a quick chat, and the agent told what one is as hidden context after the words (a chat
 * assistant that searches the web, never the Mac). The title is the user's first line, never the context's.
 */
export function quickChatLaunch(input: { text: string; instanceId?: string | undefined; model?: string | null | undefined; effort?: string | null | undefined }): HostLaunchOptions {
  const message = quickChatMessage(input.text);
  return {
    text: message.text,
    ...(message.context ? { context: message.context } : {}),
    ...(input.instanceId ? { instanceId: input.instanceId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    access: QUICK_CHAT_ACCESS,
    workspace: { type: 'root' },
    tags: [QUICK_CHAT_TAG],
  };
}

/** A conversation as a page begins to show it (the same as `AgentView` of the IPC). */
export interface HostView {
  thread: AgentThread;
  seq: number;
  capabilities: AgentCapabilities;
  catalog: AgentCatalog;
  agent: string;
}

// ----- the host ---------------------------------------------------------------------------------------------

/**
 * What an adapter of a host gives main and the window. Every write is the host's own command, sent on the user's press;
 * the host holds the conversation. What the host lacks (its `capabilities()` says) throws in words, never pretends.
 */
export interface AgentHost {
  readonly id: AgentHostId;
  readonly name: string;
  capabilities(): AgentHostCapabilities;
  /** The scopes this host is asked for (empty where it has none). */
  scopesAsked(): HostScope[];
  pairingWords(): PairingWords;

  // the link
  state(): AgentHostState;
  readonly on: boolean;
  setEnabled(on: boolean): void;
  /** Tries again now (the Mac woke, the user pressed Try Again, the host was opened). */
  wake(): void;
  shutdown(): void;
  /** Why nothing can begin, in words; null while connected. */
  whyNot(): string | null;
  /** A pairing link or code the user pasted (where `capabilities().pairing` is not `none`). */
  pairWith(text: string): Promise<void>;
  /** Pairs on one press with nothing pasted, where the host offers it on this Mac (`pairingWords().quick` says so). */
  pairQuickly?(): Promise<void>;
  forget(): Promise<void>;
  /** Opens the host's own app, where it has one on this machine; false when it could not. */
  openApp(): Promise<boolean>;

  // projects and threads
  projectList(): HostProject[];
  projectOfRoot(root: string): HostProject | null;
  /** The host's "no project", where it has one (a quick chat's or a page question's home). */
  scratchProject(): HostProject | null;
  /**
   * A project archived in the host itself (T3's `project.update` with `archived`: "Threads and files are kept"), or
   * brought back. Absent: the host has no archive of projects, and Mozel keeps the mark of its own (main/state.ts).
   */
  archiveProject?(projectId: string, archived: boolean): Promise<void>;
  /**
   * A project deleted in the host, with every conversation of it (T3's `project.delete` with `force`); its folder on disk
   * is not touched. Absent: the host deletes no projects (Mozel then only forgets its mark of it).
   */
  deleteProject?(projectId: string): Promise<void>;
  /**
   * A folder on this machine made a project of the host's (New Project in Mozel), through the host's
   * own way to add one (T3's `project.create`, Orca's `repo.add`); a folder it has already is left as it is, one it keeps
   * archived is brought back. `title`: the project's name. Absent: the host adds no projects from outside.
   */
  addProject?(root: string, title: string): Promise<void>;
  /** The projects the host has archived (its "no project" left out); absent with `archiveProject`. */
  archivedProjects?(): HostProject[];
  isScratch(threadId: string): boolean;
  /** Every thread the host lists that is not archived or removed, with its project and root. */
  threads(): Array<HostLine & { root: string; project: HostProject | null }>;
  /**
   * A thread whose row stands somewhere else than in a project's folder (a chat of one of Orca's bots stands under its
   * bot): its tab is kept although `threads()` does not list it. Absent: none.
   */
  holdsElsewhere?(threadId: string): boolean;
  line(threadId: string): HostLine | null;
  owns(threadId: string): boolean;
  /** Every conversation's line, for the sidebar's marks. */
  summaries(): ThreadSummary[];
  /** The facts the sidebar draws a conversation's row from, as a task's (no task of Mozel's is made for them). */
  tasks(tabOf: (threadId: string) => string | null): Task[];
  archivedOf(root: string): Array<{ threadId: string; title: string; at: number }>;
  /** A thread's facts as a conversation's, without following it. */
  facts(threadId: string): AgentThread | undefined;
  /** The followed thread, where it is. */
  thread(threadId: string): AgentThread | undefined;
  /** The conversation as a page begins to show it; following it begins here. */
  view(threadId: string): HostView | null;
  working(): boolean;

  // the conversation
  send(threadId: string, message: { text: string; steer: boolean; images?: ReadonlyArray<{ mediaType: string; data: string }>; context?: unknown; fresh?: boolean }): Promise<void>;
  /** The host's own command on the conversation's context (Orca's `/clear` and `/compact`), where it has one. */
  conversationCommand?(threadId: string, command: 'clear' | 'compact', instructions?: string): Promise<void>;
  interrupt(threadId: string): Promise<void>;
  /** An approval's decision, a question's answers, a plan built. */
  answer(threadId: string, answer: AgentAnswer): Promise<void>;
  /** `instance`: a model of another of the host's providers (T3's provider instance), where `providerChoices` offered it. */
  configure(threadId: string, patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; instance?: string }): Promise<void>;
  /**
   * The other providers a conversation can move to in the host, with their models, or why it cannot (the host's words):
   * for the model's chip.
   */
  providerChoices(threadId: string): AgentProviderChoices;
  rename(threadId: string, title: string): Promise<void>;
  settle(threadId: string, settled: boolean): Promise<void>;
  archive(threadId: string): Promise<void>;
  /** The plan's limits of the provider a conversation runs on, as the host reads them (T3's `usageLimits`); null when the host says none. */
  limits?(threadId: string): HostLimits | null;
  /** Every provider's plan limits as the host last said them, for the dashboard's Plan usage; absent: the host says none. */
  planUsage?(now?: number): AgentUsage[];
  /**
   * The tokens of the last days as the host counts them, with the providers it read for the whole machine;
   * `covered`: providers an earlier host already counted, which the host need not ask for. Absent: the host says none.
   */
  tokenUsage?(days: number, now?: number, covered?: ReadonlySet<string>): Promise<HostTokens>;
  /** The HTML of a page the agent showed (T3's html_render), by its id at the host; null when it cannot be had. */
  frame?(threadId: string, id: string): Promise<string | null>;
  /** A picture that came with one of the user's messages (a name the entry carries), for the page to show; null when it cannot be had. */
  image?(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null>;
  unarchive(threadId: string): Promise<void>;
  remove(threadId: string): Promise<void>;
  snooze(threadId: string, until: number | null): Promise<void>;
  snoozeTimes(now?: number): HostSnoozeTime[];
  pin(threadId: string, pinned: boolean): Promise<void>;
  markUnread(threadId: string): Promise<void>;
  autoSettle(threadId: string, enabled: boolean): Promise<void>;
  /** A new thread that knows what was said up to a turn (null: the latest); its id in Mozel. */
  fork(threadId: string, turnId: string | null, title?: string): Promise<string>;
  /** Opening the thread marks it read in the host too. */
  seen(threadId: string): Promise<void>;
  draft(threadId: string, text: string, which?: 'draft' | 'stash'): void;
  queued(threadId: string, turnId: string, change: { text: string | null } | 'steer'): Promise<void>;
  turnFiles(threadId: string, turnId: string): Array<{ path: string; status: string }>;
  turnDiff(threadId: string, turnId: string, file: string): Promise<string>;

  // a new thread
  launch(options: HostLaunchOptions): Promise<string>;
  /** The host's "no project", made if need be; its id. */
  ensureScratch(): Promise<string>;
  /** A thread without a project re-homed into a project of its own; the project's id. */
  createFromThread(threadId: string): Promise<string>;
  search(query: string, projectIds?: string[]): Promise<Array<{ threadId: string; projectId: string; snippet: string; source: string; line: HostLine | null }>>;

  // Mozel's own AI (shared/mozel-ai.ts)
  /**
   * The providers of the host's that can run a thread now, each with its models, for the choice of the AI Mozel itself
   * asks (Settings › Agents › Mozel's own AI). A host without a catalog of its own leaves this out: the registry says
   * empty for it, and the choice offers nothing of that host.
   */
  modelCatalog?(): HostModelCatalog;

  // a session the agent's own program kept (the desk's Past sessions)
  /**
   * A session Claude Code or Codex kept on this Mac, taken in by the host its own way (T3 Code's `agentSessions.import`):
   * the host reads the session's file itself and makes a conversation of its own that goes on in the same session; its
   * id in Mozel comes back. Mozel sends nothing of what was said. Absent: the host cannot take one in.
   */
  importSession?(session: HostSessionImport): Promise<HostSessionImported>;
}

/** A session of Claude Code's or Codex's own, as the desk's list named it (main/cli-sessions.ts). */
export interface HostSessionImport {
  program: 'claude' | 'codex';
  /** Its id in the program (Claude Code's session id; Codex's thread id). */
  sessionId: string;
  /** The folder it worked in. */
  cwd: string;
  /** The project's folders it may belong to, the nearest first (the folder itself, its repository's main checkout). */
  roots: string[];
  /** When its file was last written. */
  at: number;
}

export interface HostSessionImported {
  /** The conversation's id in Mozel. */
  threadId: string;
  /** How many sessions the host brought in with it (T3 Code takes in a project's recent sessions together). */
  brought: number;
}

/** The catalog's shape lives with the setting that reads it (shared/mozel-ai.ts). */
export type { HostModelCatalog };
