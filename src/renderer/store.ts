// Renderer-side store: the main-process snapshot plus UI-only state.

import type {
  AppInfo,
  AppStateSnapshot,
  DownloadInfo,
  Item,
  PtySessionInfo,
  Space, ExtensionSummary, MarksView, ReaderArticle, InboxEntry, ArchiveArea } from '../shared/ipc.ts';
import { beadOfStatus, parentOf, taskStatus, type PreviewState, type Task, type TaskChanges, type TaskStatus, type TaskDraft } from '../shared/tasks.ts';
import type { OrbitMark } from './lib/pixel-ball.ts';
import type { DrivenTab } from '../shared/ipc.ts';
import type { Bead, ThreadSummary } from '../shared/agent.ts';
import type { ProjectIcons } from '../shared/project-icons.ts';
import type { RightOrder } from '../shared/right-order.ts';
import type { AgentHostCard } from '../shared/agent-hosts.ts';
import { NO_BOTS, type OrcaBotsView } from '../shared/orca-bots.ts';

/**
 * What is open beside or over the stage. Sessions, History and Bookmarks are drawers: they
 * narrow the stage from the right and the page stays in use. Settings and the Wall take the
 * stage itself.
 */
export type Panel = 'agents' | 'history' | 'settings' | 'bookmarks' | 'wall' | 'tasks' | 'dashboard' | 'review' | 'harness' | 'simulator' | 'bot' | null;

/** A drawer stands beside the page and pushes it; the page is still shown. */
export function isDrawer(panel: Panel): panel is 'agents' | 'history' | 'bookmarks' | 'review' | 'harness' | 'simulator' {
  return panel === 'agents' || panel === 'history' || panel === 'bookmarks' || panel === 'review' || panel === 'harness' || panel === 'simulator';
}

/** The Sessions drawer and the Wall show every session with its own reply field: the strip under the page stays away. */
export function carriesReplies(panel: Panel): boolean {
  return panel === 'agents' || panel === 'wall';
}

/** Settings, the Wall, the dashboard and the desk cover the stage: no item is on screen while one of them is open. */
export function covers(panel: Panel): panel is 'settings' | 'wall' | 'tasks' | 'dashboard' | 'bot' {
  return panel === 'settings' || panel === 'wall' || panel === 'tasks' || panel === 'dashboard' || panel === 'bot';
}

/**
 * What a toast offers to undo: a conversation just settled, tabs the filter closed together (how many), or the ordinary
 * pages the broom closed (main keeps where they stood, under this id).
 */
/** What a toast's press does: undo what it says, or (`reveal`, a file saved from a conversation) show it in Finder. */
export type ToastUndo = { threadId: string } | { reopen: number } | { pages: string } | { unarchive: string; hostId?: string | null; all?: boolean } | { unarchiveMany: string[] } | { reveal: string };

export interface UiState {
  snapshot: AppStateSnapshot | null;
  sessions: PtySessionInfo[];
  downloads: DownloadInfo[];
  extensions: ExtensionSummary[];
  /** Focus mode: show only the active pane of a layout without dropping the layout. */
  focus: boolean;
  /** Reader view for one web item; `article` is null while extracting. */
  reader: { itemId: string; article: ReaderArticle | null; loading: boolean } | null;
  /** The pointer that marks elements of a page for a conversation, where one is on or its marks still wait (main/page-marks.ts). */
  marks: MarksView | null;
  /** The page whose bar's Agent button has the send picker open (main/send-picker.ts), or null. */
  pickerFor: string | null;
  panel: Panel;
  /** The whole sidebar is on screen (pinned there, or peeking). */
  sidebarVisible: boolean;
  /** The sidebar is showing because the pointer rested on the rail or reached the left edge; it folds again when the pointer leaves. */
  sidebarPeek: boolean;
  /** What the sidebar folds to: a rail of icons, or nothing at all. */
  sidebarFold: 'rail' | 'hidden';
  /** The right sidebar, where the projects are: on screen (pinned there, or peeking), and peeking. */
  projectsVisible: boolean;
  projectsPeek: boolean;
  downloadsOpen: boolean;
  /** The downloads list was opened by a download, not by the user: it closes a few seconds after the last one ends. */
  downloadsAuto: boolean;
  /** What was told while the user looked elsewhere (main/notify.ts), newest first (rows of the sidebar's lens of what waits). */
  inbox: InboxEntry[];
  hoverUrl: string;
  info: AppInfo | null;
  toast: string | null;
  /** The conversation the toast offers to bring back (it was just settled), or null. */
  toastUndo: ToastUndo | null;
  /** Session ids of agents that went idle while out of view. */
  attention: string[];
  /** Terminals (tab ids) moved to windows of their own: their panes here say where they are. */
  terminalsOut: string[];
  /** Work given to an agent (shared/tasks.ts): the tasks that are not put away. Each is a tab; this says which tabs. */
  tasks: Task[];
  /** Every conversation with an agent, in a line (shared/agent.ts): what the sidebar, the marks and the strip know of one. */
  threads: ThreadSummary[];
  /** What each task changed against where it started, as last read (the square mark, and the count in a pane's bar). */
  taskChanges: Record<string, TaskChanges | null>;
  /** Tasks kept for later: in their project's folder until started or taken out. */
  drafts: TaskDraft[];
  /** What the right sidebar's Archived holds, from main. */
  archiveArea: ArchiveArea;
  /** Each conversation's dev server (Preview), by the conversation's id: only those whose project has one, or one running. */
  previews: Record<string, PreviewState>;
  /** Tabs whose page asks something that is not on screen (the page is behind another): ids from main. */
  asking: string[];
  /** The lent tabs an agent drives now, from main (main/driving.ts): their rows and pages are marked. */
  driving: DrivenTab[];
  /** The conversations that keep their lent tabs' sign-ins on this Mac, from main. */
  keptSignIns: string[];
  /** Hosts with saved passwords (address chip). */
  passwordHosts: string[];
  /** What each project wears, by its folder; a folder not in it wears the cube. */
  projectIcons: ProjectIcons;
  /** The right sidebar's manual order (shared/right-order.ts), every place's list, from main. */
  rightOrder: RightOrder;
  /** The hosts of conversations (shared/agent-hosts.ts), as main last said them: the sidebar's sections per host, Settings' blocks. */
  hosts: AgentHostCard[];
  /** Orca's bots (shared/orca-bots.ts), as main last said them: under Orca's rule on the right. */
  orcaBots: OrcaBotsView;
  /** The bot or group whose page covers the stage (the panel `bot`), or the sheet for a new bot or group. */
  botPage: { kind: 'bot' | 'group'; id: string } | { kind: 'new-bot' | 'new-group' } | null;
}

type Listener = (state: UiState) => void;

export class Store {
  state: UiState = {
    snapshot: null,
    sessions: [],
    downloads: [],
    extensions: [],
    focus: false,
    reader: null,
    marks: null,
    pickerFor: null,
    panel: null,
    sidebarVisible: true,
    sidebarPeek: false,
    sidebarFold: 'rail',
    projectsVisible: true,
    projectsPeek: false,
    downloadsOpen: false,
    downloadsAuto: false,
    inbox: [],
    hoverUrl: '',
    info: null,
    toast: null,
    toastUndo: null,
    attention: [],
    terminalsOut: [],
    tasks: [],
    threads: [],
    taskChanges: {},
    drafts: [],
    archiveArea: { projects: [], threads: [] },
    previews: {},
    asking: [],
    driving: [],
    keptSignIns: [],
    passwordHosts: [],
    projectIcons: {},
    rightOrder: {},
    hosts: [],
    orcaBots: NO_BOTS,
    botPage: null,
  };
  private listeners = new Set<Listener>();
  private scheduled = false;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  update(patch: Partial<UiState> | ((state: UiState) => Partial<UiState>)): void {
    const next = typeof patch === 'function' ? patch(this.state) : patch;
    // A list main sends again unchanged (the conversations, the tasks: on every turn of any agent) keeps the value it
    // had, and a patch that changes nothing draws nothing: redrawing every view for unchanged lists is slow. The same
    // value passed again still draws.
    let changed = false;
    const kept: Partial<UiState> = {};
    for (const key of Object.keys(next) as Array<keyof UiState>) {
      const value = next[key];
      const now = this.state[key];
      if (value !== now && sameData(value, now)) (kept as Record<string, unknown>)[key] = now;
      else {
        (kept as Record<string, unknown>)[key] = value;
        changed = true;
      }
    }
    if (!changed) return;
    this.state = { ...this.state, ...kept };
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      for (const listener of this.listeners) listener(this.state);
    });
  }

  // ----- derived -----------------------------------------------------------------

  activeSpace(): Space | null {
    const snap = this.state.snapshot;
    return snap?.spaces.find((s) => s.id === snap.activeSpaceId) ?? snap?.spaces[0] ?? null;
  }

  activeItem(): Item | null {
    const space = this.activeSpace();
    const snap = this.state.snapshot;
    return space?.activeItemId && snap ? (snap.items[space.activeItemId] ?? null) : null;
  }

  /** The space a tab stands in, whichever it is (the right sidebar draws every space's projects). */
  spaceOfItem(itemId: string): Space | null {
    return this.state.snapshot?.spaces.find((space) => space.itemIds.includes(itemId)) ?? null;
  }

  /** The space a folder stands in. */
  spaceOfGroup(groupId: string): Space | null {
    return this.state.snapshot?.spaces.find((space) => space.groups.some((group) => group.id === groupId)) ?? null;
  }

  itemsOf(space: Space): Item[] {
    const snap = this.state.snapshot;
    if (!snap) return [];
    return space.itemIds.map((itemId) => snap.items[itemId]).filter((x): x is Item => x !== undefined);
  }

  allItems(): Item[] {
    return Object.values(this.state.snapshot?.items ?? {});
  }

  session(sessionId: string): PtySessionInfo | undefined {
    return this.state.sessions.find((s) => s.id === sessionId);
  }

  /** The task whose agent a tab is: a terminal's session, or a conversation. */
  taskOf(item: Item | null | undefined): Task | undefined {
    return taskOfItem(this.state.tasks, item);
  }

  /** Where a task stands and the mark that says so. */
  taskState(task: Task): { status: TaskStatus; bead: Bead } {
    return taskStateIn(this.state, task);
  }
}

/** Two values of the state that hold the same data: plain arrays and objects (what main sends) compared as JSON. */
function sameData(a: unknown, b: unknown): boolean {
  const plain = (v: unknown): boolean => Array.isArray(v) || (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype);
  if (!plain(a) || !plain(b)) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

export function taskOfItem(tasks: readonly Task[], item: Item | null | undefined): Task | undefined {
  if (item?.kind === 'terminal') return item.sessionId ? tasks.find((task) => task.sessionId === item.sessionId) : undefined;
  if (item?.kind === 'agent') return tasks.find((task) => task.threadId === item.threadId);
  return undefined;
}

/**
 * What turns round a task's figure: what its agent asked for that runs now, one level below it. Its children at work
 * (tasks it started, each in the tint of its place among them, as their figures are) and the helpers its turn runs (its
 * own sub-agents). A child's own helpers and children turn round the child.
 */
export function orbitIn(state: Pick<UiState, 'sessions' | 'threads' | 'attention' | 'taskChanges' | 'tasks'>, task: Task): OrbitMark[] {
  if (!task.threadId) return [];
  const marks: OrbitMark[] = [];
  const children = state.tasks.filter((one) => parentOf(one) === task.threadId).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  children.forEach((child, kid) => {
    // A host's helper is counted once, as a helper (the lead's own `helpers`), not also as a child at work.
    if (child.archivedAt === null && child.subagent !== true && taskStateIn(state, child).bead === 'works') marks.push({ kind: 'maker', kid });
  });
  const helpers = state.threads.find((thread) => thread.id === task.threadId)?.helpers ?? 0;
  for (let index = 0; index < helpers; index += 1) marks.push({ kind: 'finder' });
  return marks;
}

export function taskStateIn(state: Pick<UiState, 'sessions' | 'threads' | 'attention' | 'taskChanges'>, task: Task): { status: TaskStatus; bead: Bead } {
  const session = task.sessionId ? (state.sessions.find((s) => s.id === task.sessionId) ?? null) : null;
  const thread = task.threadId ? (state.threads.find((t) => t.id === task.threadId) ?? null) : null;
  const status = taskStatus(task, session, state.taskChanges[task.id], session !== null && state.attention.includes(session.id), thread);
  return { status, bead: beadOfStatus(status.kind) };
}
