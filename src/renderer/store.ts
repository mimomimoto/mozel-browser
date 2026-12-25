// Renderer-side store: the main-process snapshot plus UI-only state.

import type {
  AppInfo,
  AppStateSnapshot,
  DownloadInfo,
  Item,
  PtySessionInfo,
  Space, ExtensionSummary, MarksView, ReaderArticle, ArchiveArea } from '../shared/ipc.ts';
import { beadOfStatus, parentOf, taskStatus, type Task, type TaskChanges, type TaskStatus, type TaskDraft } from '../shared/tasks.ts';
import type { OrbitMark } from './lib/pixel-ball.ts';
import type { DrivenTab } from '../shared/ipc.ts';
import { sameData as sameJsonData } from '../shared/same-data.ts';
import type { Bead, ThreadSummary } from '../shared/agent.ts';
import type { ProjectIcons } from '../shared/project-icons.ts';
import type { RightOrder } from '../shared/right-order.ts';
import type { AgentHostCard } from '../shared/agent-hosts.ts';
import { NO_BOTS, type OrcaBotsView } from '../shared/orca-bots.ts';

/**
 * What is open beside or over the stage. Drawers (Sessions, History, Bookmarks, …) narrow the stage from the right and
 * the page stays in use; Settings and the Wall take the stage itself.
 */
export type Panel = 'agents' | 'history' | 'settings' | 'bookmarks' | 'wall' | 'tasks' | 'review' | 'simulator' | 'bot' | null;

export function isDrawer(panel: Panel): panel is 'agents' | 'history' | 'bookmarks' | 'review' | 'simulator' {
  return panel === 'agents' || panel === 'history' || panel === 'bookmarks' || panel === 'review' || panel === 'simulator';
}

/** The Sessions drawer and the Wall show a reply field per session, so the strip under the page stays away. */
export function carriesReplies(panel: Panel): boolean {
  return panel === 'agents' || panel === 'wall';
}

/** Panels that cover the stage: no item is on screen while one is open. */
export function covers(panel: Panel): panel is 'settings' | 'wall' | 'tasks' | 'bot' {
  return panel === 'settings' || panel === 'wall' || panel === 'tasks' || panel === 'bot';
}

/**
 * What a toast's press does: undo what it says (a conversation just archived, tabs the filter closed together, the
 * ordinary pages the broom closed, kept by main under this id), or `reveal` a file saved from a conversation in Finder.
 */
export type ToastUndo = { threadId: string } | { reopen: number } | { pages: string } | { unarchive: string; hostId?: string | null; all?: boolean } | { reveal: string };

export interface UiState {
  snapshot: AppStateSnapshot | null;
  sessions: PtySessionInfo[];
  downloads: DownloadInfo[];
  extensions: ExtensionSummary[];
  /** Focus mode: show only the active pane of a layout without dropping the layout. */
  focus: boolean;
  /** Reader view for one web item; `article` is null while extracting. */
  reader: { itemId: string; article: ReaderArticle | null } | null;
  /** The pointer that marks a page's elements for a conversation, while on or while its marks wait (main/page-marks.ts). */
  marks: MarksView | null;
  /** The page whose Agent button has the send picker open (main/send-picker.ts), or null. */
  pickerFor: string | null;
  panel: Panel;
  /** The whole sidebar is on screen (pinned or peeking). */
  sidebarVisible: boolean;
  /** The sidebar shows because the pointer reached the left edge; it folds when the pointer leaves. */
  sidebarPeek: boolean;
  /** The right sidebar (projects): on screen (pinned or peeking), and whether it is peeking. */
  projectsVisible: boolean;
  projectsPeek: boolean;
  downloadsOpen: boolean;
  /** The downloads list was opened by a download, not the user: it closes a few seconds after the last one ends. */
  downloadsAuto: boolean;
  /** Notifications that arrived while the user looked elsewhere (main/notify.ts), newest first. */
  hoverUrl: string;
  info: AppInfo | null;
  toast: string | null;
  /** What the toast's press undoes or reveals, or null. */
  toastUndo: ToastUndo | null;
  /** Session ids of agents that went idle while out of view. */
  attention: string[];
  /** Terminals (tab ids) moved to their own windows; their panes here say where they are. */
  terminalsOut: string[];
  /** The one of them the user looks at there now. */
  terminalFront: string | null;
  /** Tasks given to agents that are not archived (shared/tasks.ts). Each is a tab. */
  tasks: Task[];
  /** Every conversation as a summary line (shared/agent.ts), for the sidebar, the marks and the strip. */
  threads: ThreadSummary[];
  /** What each task changed since it started, as last read (the square mark, and the count in a pane's bar). */
  taskChanges: Record<string, TaskChanges | null>;
  /** Tasks kept for later: in their project's folder until started or removed. */
  drafts: TaskDraft[];
  /** What the right sidebar's Archived section holds, from main. */
  archiveArea: ArchiveArea;
  /** Each conversation's dev server (Preview) by conversation id: only those whose project has one, or one running. */
  /** Tabs whose page asks something while it is behind another (ids from main). */
  asking: string[];
  /** The lent tabs an agent drives now (main/driving.ts); their rows and pages are marked. */
  driving: DrivenTab[];
  /** The conversations that keep their lent tabs' sign-ins on this Mac, from main. */
  keptSignIns: string[];
  /** Hosts with saved passwords (address chip). */
  passwordHosts: string[];
  /** Each project's mark by folder; a folder not listed wears the cube. */
  projectIcons: ProjectIcons;
  /** The right sidebar's manual order for every list (shared/right-order.ts), from main. */
  rightOrder: RightOrder;
  /** The conversation hosts (shared/agent-hosts.ts) as main last reported them: the sidebar's host sections, Settings' blocks. */
  hosts: AgentHostCard[];
  /** Orca's bots (shared/orca-bots.ts) as main last reported them, shown under Orca on the right. */
  orcaBots: OrcaBotsView;
  /** The bot or group whose page covers the stage (panel `bot`), or the sheet for a new bot or group. */
  botPage: { kind: 'bot' | 'group'; id: string } | { kind: 'new-bot' | 'new-group' } | null;
}

/** Whether this window names a download now: a private space's own only there, and there no other. */
export function namesDownload(state: UiState, download: DownloadInfo): boolean {
  const space = state.snapshot?.spaces.find((one) => one.id === state.snapshot?.activeSpaceId);
  return download.privateIn === (space?.private ? space.id : null);
}

/** The downloads this window names now (`namesDownload`). */
export function downloadsHere(state: UiState): DownloadInfo[] {
  return state.downloads.filter((one) => namesDownload(state, one));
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
    projectsVisible: true,
    projectsPeek: false,
    downloadsOpen: false,
    downloadsAuto: false,
    hoverUrl: '',
    info: null,
    toast: null,
    toastUndo: null,
    attention: [],
    terminalsOut: [],
    terminalFront: null,
    tasks: [],
    threads: [],
    taskChanges: {},
    drafts: [],
    archiveArea: { projects: [], threads: [] },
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
    // A list main resends unchanged (conversations and tasks, on every turn of any agent) keeps its old value, and a patch
    // that changes nothing redraws nothing, since redrawing every view is slow. The same object passed again still redraws.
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

  /** A task's status and its bead. */
  taskState(task: Task): { status: TaskStatus; bead: Bead } {
    return taskStateIn(this.state, task);
  }
}

/**
 * Whether two state values hold the same data: plain arrays and objects (what main sends), compared as JSON would write
 * them (shared/same-data.ts). Anything else is the same only when it is the same value.
 */
function sameData(a: unknown, b: unknown): boolean {
  const plain = (v: unknown): boolean => Array.isArray(v) || (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype);
  return plain(a) && plain(b) && sameJsonData(a, b);
}

export function taskOfItem(tasks: readonly Task[], item: Item | null | undefined): Task | undefined {
  if (item?.kind === 'terminal') return item.sessionId ? tasks.find((task) => task.sessionId === item.sessionId) : undefined;
  if (item?.kind === 'agent') return tasks.find((task) => task.threadId === item.threadId);
  return undefined;
}

/**
 * What circles a task's figure: what runs below it now, one level down. Its working children (tasks it started) and
 * the helpers its turn runs (its own sub-agents). A child's own helpers and children circle the child.
 */
export function orbitIn(state: Pick<UiState, 'sessions' | 'threads' | 'attention' | 'taskChanges' | 'tasks'>, task: Task): OrbitMark[] {
  if (!task.threadId) return [];
  const marks: OrbitMark[] = [];
  const children = state.tasks.filter((one) => parentOf(one) === task.threadId).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  children.forEach((child, kid) => {
    // A host's helper is counted once, as a helper (the lead's own `helpers`), not also as a working child.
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
