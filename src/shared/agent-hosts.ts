// A host of coding-agent conversations: a program of the user's on this machine that creates, runs, answers and keeps
// threads. Mozel shows them in its own window and acts on them with the host's own commands. T3 Code and Orca are
// adapters of this one interface, so the window, the sidebar, the intercept and Settings know hosts, never one host.
// Pure: shapes only.
//
// Names. A host's conversation is named `<hostId>-<the host's id, encoded>`: letters, digits and `-` stay, any other
// character becomes `_` plus its UTF-8 bytes in hex (`_` itself is `_5f`). Reversible; a UUID is unchanged.

import type { AgentAccess, AgentAnswer, AgentCapabilities, AgentCatalog, AgentEvent, AgentProviderChoices, AgentThread, ThreadSummary } from './agent.ts';
import type { HostModelCatalog } from './mozel-ai.ts';
import type { Task } from './tasks.ts';
import { QUICK_CHAT_TAG, quickChatMessage } from './quick-chat.ts';

/** The hosts Mozel knows, by the prefix their conversations carry. Adapters: main/t3/link.ts, main/orca/link.ts. */
export const HOST_IDS = ['t3', 'orca'] as const;
export type AgentHostId = (typeof HOST_IDS)[number];

/** What is said of a host wherever it is named, with the mark its own app ships (assets/hosts/, see its NOTICE). */
export const HOST_INFO: Readonly<Record<AgentHostId, { name: string; mark: string; conversation: string; conversations: string }>> = {
  t3: { name: 'T3 Code', mark: 't3.png', conversation: 'thread', conversations: 'threads' },
  orca: { name: 'Orca', mark: 'orca.png', conversation: 'chat', conversations: 'chats' },
};

/**
 * What a host calls one conversation in its own app (T3 Code: a thread; Orca: a chat), for every string that names
 * one: one host's screens never use another host's word. Mozel's own word, "conversation", for anything else.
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

/** What the ids asked about last came apart into: a list asks about each of its rows, several times a second. */
const APART_MAX = 4_000;
const apart = new Map<string, { hostId: AgentHostId; own: string } | null>();

/** Which host a conversation's id names, and the host's own id in it; null for a conversation of Mozel's own. */
export function hostOfConversation(conversationId: string): { hostId: AgentHostId; own: string } | null {
  const known = apart.get(conversationId);
  if (known !== undefined) return known;
  const read = readConversationId(conversationId);
  if (apart.size >= APART_MAX) apart.clear();
  apart.set(conversationId, read);
  return read;
}

function readConversationId(conversationId: string): { hostId: AgentHostId; own: string } | null {
  const dash = conversationId.indexOf('-');
  if (dash <= 0 || conversationId.length > CONVERSATION_ID_MAX) return null;
  const hostId = conversationId.slice(0, dash);
  if (!isHostId(hostId)) return null;
  const own = ownIdOf(conversationId.slice(dash + 1));
  return own === null ? null : { hostId, own };
}

// ----- what Settings shows -----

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
  /** Settings' note on the link beyond its state (a host whose door is open to every program on this Mac says so). */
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
   * How Mozel is let in: a pairing link pasted once (T3), a code shown by the host and typed here (Orca), the host's own
   * password where it has one, or nothing but the host running.
   */
  pairing: 'link' | 'code' | 'password' | 'none';
  /** The host has scopes a credential is granted (shown scope by scope). */
  scopes: boolean;
  /** The host makes a worktree for a thread when asked. */
  worktree: boolean;
  /** The host keeps whether a thread was read, and can call it unread again. */
  markUnread: boolean;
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
  /** The root folders of its projects that the user took into Mozel: those the sidebar shows under its mark. */
  roots: string[];
}

// ----- the host's projects and threads -----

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

/**
 * A followed conversation's status while its host waits on work after its run ended (`HostLine.held`): the event that
 * marks the thread working with those words, or idle again when the wait is over (only a working status Mozel set
 * this way is undone: `was` is what it set last). Null when nothing changes, or while a turn runs or the user is asked.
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
interface HostLimit {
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
  /** Whether a run is at work now, as the host says (a sidebar arranged by host reads it); absent: read `activity`. */
  working?: boolean;
  /**
   * What the host still waits on after a run ended, in words ("Waiting on a subagent", "Background work running"): a
   * sub-agent, a background command, a monitor. Such a conversation counts as working. Absent or null: nothing.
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
  lastVisited: number | null;
  /** Settled at the host: done with there. Its row in Mozel, where it has one, stays; the chooser does not offer it by itself. */
  settled: number | null;
  archived: boolean;
  deleted: boolean;
  limitedUntil: number | null;
  planWaits: boolean;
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
   * `relationshipToParent: subagent`). Mozel nests it under its lead.
   */
  subagentOf?: string;
  /**
   * A sub-agent that is a conversation of its own, not only a helper on its lead's run. T3 Code: a child that can be
   * sent messages (`creationSource` other than `provider`, `isProviderNativeSubagentThread` false), or one the user wrote
   * in. Absent: a helper, whose work is its lead's.
   */
  subagentOwn?: true;
  createdAt: number;
  updatedAt: number;
}

const ENDED: ReadonlySet<string> = new Set(['completed', 'interrupted', 'failed', 'cancelled']);
/** Whether a run of the conversation is under way, by the host's last word on it. */
export const runUnderWay = (line: Pick<HostLine, 'activity'>): boolean => line.activity !== null && !ENDED.has(line.activity);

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
 * A quick chat is a clean chat: in the host's own "No project" (T3 Code gives each such thread a new, empty folder
 * under its home), never a project or the user's home, and on the host's most restrictive access that still answers:
 * every command and file change waits for approval (T3's `approval-required`).
 */
export const QUICK_CHAT_ACCESS: AgentAccess = 'supervised';

/**
 * The launch of a quick chat's first message: no project, no user folder, the host's root workspace, Supervised;
 * tagged as a quick chat, with hidden context after the words telling the agent what a quick chat is (a chat assistant
 * that searches the web, never the Mac). The title is the user's first line, never the context.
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

// ----- the host -----

/**
 * What a host adapter gives main and the window. Every write is the host's own command, sent on the user's press; the
 * host holds the conversation. A missing capability (see `capabilities()`) throws with a message, never pretends.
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
   * A folder on this machine made a project of the host's (New Project in Mozel), through the host's
   * own way to add one (T3's `project.create`, Orca's `repo.add`); a folder it has already is left as it is, one it keeps
   * archived is brought back. `title`: the project's name. Absent: the host adds no projects from outside.
   */
  addProject?(root: string, title: string): Promise<void>;
  /** The projects archived at the host, its "no project" left out: read once, for a profile that had them in its own Archived. Absent: it archives none. */
  archivedProjects?(): HostProject[];
  /** The project a thread is in, one archived at the host too; null for a thread the host does not list. */
  projectOfThread(threadId: string): HostProject | null;
  isScratch(threadId: string): boolean;
  /** Every thread the host lists that is not archived or removed, with its project and root. */
  threads(): Array<HostLine & { root: string; project: HostProject | null }>;
  /**
   * A thread whose row stands somewhere else than in a project's folder (a chat of one of Orca's bots stands under its
   * bot): its tab is kept although `threads()` does not list it. Absent: none.
   */
  holdsElsewhere?(threadId: string): boolean;
  /** One of those that is over (the Home Chat before a new one was begun): nothing stands for it any more, so its tab goes. */
  endedElsewhere?(threadId: string): boolean;
  /** What the host last said of a thread, one it keeps archived too; null for one its lists do not name. */
  line(threadId: string): HostLine | null;
  /**
   * Whether the host still has a thread its lists do not name; null when it gave no answer. Absent: it cannot be asked, and
   * the row stays until the user puts it away.
   */
  has?(threadId: string): Promise<boolean | null>;
  owns(threadId: string): boolean;
  /** The lines of these conversations (those that stand in Mozel) for the sidebar's marks; of all the host lists without `of`. */
  summaries(of?: ReadonlySet<string>): ThreadSummary[];
  /** The facts the sidebar draws their rows from, as a task's (no task of Mozel's is made for them). */
  tasks(tabOf: (threadId: string) => string | null, of?: ReadonlySet<string>): Task[];
  /** A thread's facts as a conversation's, without following it. */
  facts(threadId: string): AgentThread | undefined;
  /** The followed thread, where it is. */
  thread(threadId: string): AgentThread | undefined;
  /** The conversation as a page begins to show it; following it begins here. */
  view(threadId: string): HostView | null;
  /** A page shows again what it read before: the number of the last event, or null when the host let go of it meanwhile. */
  followed(threadId: string): number | null;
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
  /** The plan's limits of the provider a conversation runs on, as the host reads them (T3's `usageLimits`); null when the host says none. */
  limits?(threadId: string): HostLimits | null;
  /**
   * A call's output, answer or diff that the host kept to itself (`ToolEntry.left`), read when the user opens the call;
   * and all of them at once, before a conversation is saved to a file. Absent: the host leaves nothing out.
   */
  callWhole?(threadId: string, entryId: string): Promise<void>;
  readWhole?(threadId: string): Promise<void>;
  /** The HTML of a page the agent showed (T3's html_render), by its id at the host; null when it cannot be had. */
  frame?(threadId: string, id: string): Promise<string | null>;
  /** A picture that came with one of the user's messages (a name the entry carries), for the page to show; null when it cannot be had. */
  image?(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null>;
  /**
   * The three ways Mozel puts a thread away at the host, for the threads Mozel made for itself alone, never for a
   * conversation of the user's: one of a page or a board that is gone (`shelve`: it is kept), an ask of Mozel's own once it
   * is answered (`archive`), and a page's that never asked anything (`remove`). The user's list in Mozel is Mozel's
   * (main/kept-list.ts): what is archived there stays at the host as it was.
   */
  shelve(threadId: string): Promise<void>;
  archive(threadId: string): Promise<void>;
  remove(threadId: string): Promise<void>;
  markUnread(threadId: string): Promise<void>;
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

  // The model for small jobs (shared/mozel-ai.ts)
  /**
   * The host's providers that can run a thread now, with their models, for Settings › Agents › Small jobs. A host
   * without its own catalog leaves this out and offers nothing there.
   */
  modelCatalog?(): HostModelCatalog;

  // A session the agent's own program kept (the desk's Past sessions)
  /**
   * A session Claude Code or Codex kept on this Mac, imported by the host itself (T3 Code's `agentSessions.import`): the
   * host reads the session file and makes a conversation that continues it; returns its id in Mozel. Mozel sends none of
   * the conversation's content. Absent: the host cannot import.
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
