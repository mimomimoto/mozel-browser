// The IPC contract between the chrome renderer and the main process.
// Single source of truth: channel names, request schemas (validated in main),
// response types, and main -> renderer event payloads. The preload only forwards
// channels listed here.

import { aboutSchema, askToken, geometrySchema, questionSchema, type About, type Answer, type AskPlace, type AskShow } from './ask.ts';
import { v, type Infer, type Schema } from './validate.ts';
import { FENCE_LANG, SAVE_TABLE_CELL, SAVE_TABLE_COLS, SAVE_TABLE_ROWS, SAVE_TEXT_MAX } from './chat-save.ts';
import { WAV_MAX_BASE64 } from './voice.ts';
import { THREAD_ID, type ReviewThread } from './review-threads.ts';
import { ARRANGE_PATTERNS, MAX_PANES, type Tree } from './layout.ts';
import { THROUGH_MAX, THROUGH_MIN, type MaterialSettings } from './material.ts';
import type { ProjectEnv } from './project-env.ts';
import { TRAY_KEEP_DAYS_MAX, TRAY_KEEP_ITEMS_MAX, type TrayKeep } from './trays.ts';
import type { T3SnoozeTime } from './t3-shell.ts';
import { HOST_IDS, type AgentHostCard, type AgentHostId, type AgentHostState, type HostLimits } from './agent-hosts.ts';
import type { StashEntry } from './stash.ts';
import { orcaBotsEventChannels, orcaBotsInvokeSchemas, type OrcaBotsEventPayloads, type OrcaBotsInvokeResponses } from './orca-bots-ipc.ts';
import type { PinboardEntry } from './pinboard.ts';
import { AI_USES, type AiChoice, type AiUse, type HostModelCatalog, type MozelAiSettings } from './mozel-ai.ts';
import type { PluginView, SkillView } from './plugins.ts';
import type { FigureLevel, InboxLine, OwnScript, PreviewState, PullRequest, PullRequestLine, Task, TaskChanges, TaskCommit, TaskDraft } from './tasks.ts';
import type { Wiki } from './wiki.ts';
import type { ContextClip } from './context-clip.ts';
import type { NowPlaying } from './now-playing.ts';
import { PAGE_CHAT_WIDTH, type PageChatSetting } from './page-chat.ts';
import { SIM_UDID, type SimDevice } from './simulator.ts';
import type { EvalCase, EvalRun } from './evals.ts';
import { DESIGN_PROPS, type DesignLook } from './page-element.ts';
import type { DiffHit } from './diff-view.ts';
import type { FindingsState } from './findings.ts';
import type { Schedule } from './schedules.ts';
import type { UpdateSettings } from './updates.ts';
import type { Workflow } from './workflow.ts';
import type { GuideState } from './guide.ts';
import type { ScoreCommit, ScoreLine } from './score.ts';
import type { CommitThreads } from './commit-threads.ts';
import type { ProjectDigest, Suggestion } from './digest.ts';
import type { TeamNote } from './team.ts';
import { HARNESS_WORDS_MAX, type HarnessConflict, type HarnessMap, type HarnessProposal } from './harness.ts';
import type { HarnessUse } from './harness-use.ts';
import type { HarnessHistory } from './harness-history.ts';
import type { HarnessRecommendation } from './harness-recommend.ts';
import type { HostKeysView } from './host-keys.ts';
import type { ActivityEntry, DashboardView, WidgetProposal } from './widgets.ts';
import { DASH_STYLES, DASHBOARD_NAME_MAX, type DashStyle } from './dash-styles.ts';
import type { WindowChoice } from './windows.ts';
import type { VaultId } from './vaults.ts';
import { GLYPH_MAX, SPACE_ICON_IDS, type SpaceIconId } from './space-icons.ts';
import type { PictureOutcome, ProjectIcons, ProjectMark } from './project-icons.ts';
import { LIST_ORDERS, type ListOrder } from './list-order.ts';
import { ORDER_ID_MAX, ORDER_IDS_MAX, ORDER_KEY_MAX, type RightOrder } from './right-order.ts';
import { KIT_AGENT_IDS, type KitPlan, type KitView } from './skills-mcp.ts';
import type { FoundBrowser, SetupLook } from './first-run.ts';
import type { AgentAccess, AgentCapabilities, AgentCatalog, AgentModel, AgentEvent, AgentProviderChoices, AgentThread, AgentUsage, Bead, BehindProcess, PresetDriver, SecretAsk, ThreadSummary } from './agent.ts';

// ---------------------------------------------------------------------------
// Data model (snapshots sent to the renderer)
// ---------------------------------------------------------------------------

/** A window the system-wide key took, for the field over any app: its picture (base64), its app and its title. */
export interface FloatPicture {
  mediaType: 'image/jpeg';
  data: string;
  app: string;
  title: string;
  /** Its text, read through the system's accessibility, where Mozel may read it. */
  text?: string;
}


export interface LoadError {
  code: number;
  description: string;
  url: string;
}

export interface WebItem {
  kind: 'web';
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  pinned: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  crashed: boolean;
  error: LoadError | null;
  audible: boolean;
  muted: boolean;
  /** A video plays on the page (so it can be put into a window of its own), and whether it is in one now. */
  video: boolean;
  pip: boolean;
  zoom: number; // percent, 100 = default
  /** The renderer process was dropped to save memory; it reloads when shown again. */
  asleep: boolean;
  /** Shown in its own window (pop-out); the pane shows a placeholder meanwhile. */
  poppedOut: boolean;
  /** The user's own name for the tab; cleared when the tab moves to another site. */
  customTitle: string | null;
  /** The address the tab was pinned with; clicking the active pinned tab returns to it. */
  pinnedUrl: string | null;
  /**
   * The favorite or the bookmark this tab belongs to: it was opened from there, or put there
   * while open. It is shown there (the tile, the bookmark's row) and not in the list of tabs.
   * At most one of the two; null = an ordinary tab (shared/home.ts).
   */
  favoriteId: string | null;
  bookmarkId: string | null;
  /**
   * A tab of an agent's: in a profile of its conversation's own, in memory, without the user's sign-ins. `lent`: the
   * agent may drive it now (main/agent-browser.ts); taken back, it stays a tab of that profile. Null for the user's.
   */
  agent: { threadId: string; lent: boolean } | null;
  /**
   * The page's own conversation (shared/page-chat.ts): one a tab, made the first time the user asks
   * about the page, kept while the tab lives; shown in a panel at the right of its pane while `open`. Absent or null: none.
   */
  pageChat?: PageChat | null;
  /** The conversation it was last sent to from the Agent picker; absent or null: none. */
  sent?: SentTo | null;
  /** The user took it out of its project's tray by hand after a send: a later send leaves it where it is. */
  stayPut?: boolean;
}

/**
 * The conversation a page or a board was last sent to (the picker): its row in the left sidebar wears
 * that conversation's figure, and a press on it opens the conversation. `title` is the conversation's as it was then.
 */
export interface SentTo {
  threadId: string;
  title: string;
  at: number;
}

/** A tab's page conversation, as its tab keeps it. */
export interface PageChat {
  threadId: string;
  /** Its panel stands beside the page. */
  open: boolean;
  /** The address the agent was last told of ('' before the first question): another document is told with the next one. */
  about: string;
}

/**
 * A board's own conversation (main/board-chat.ts): a T3 thread beside the board's pane, to brainstorm
 * with while drawing. `path`: the board's file (its tab's `path`); `about`: the mark of the board as it was last
 * told ('' before the first message): a changed board goes with the next one.
 */
export interface BoardChat {
  threadId: string;
  open: boolean;
  about: string;
  path: string;
  /** The turns whose drawing landed on the board (the last hundred): never drawn a second time, also after a restart. */
  drawn?: string[];
}

export interface PasswordEntry {
  id: string;
  host: string;
  username: string;
  /** The account beside the name, where the sign-in asks for one (an account id or alias, a tenant). */
  account?: string;
  updatedAt: number;
}

/** A saved payment card as the chrome page sees it: never its number, never a security code (main/cards.ts). */
export interface CardEntry {
  id: string;
  brand: string;
  last4: string;
  /** 1 to 12, or 0 when it was saved without one. */
  expMonth: number;
  expYear: number;
  nickname: string;
  updatedAt: number;
}

/** One row of the list under a page's field (main/autofill.ts draws it in the fill view). */
export interface FillRow {
  kind: 'login' | 'card';
  /** The username, or the card's network and last four. */
  title: string;
  /** Where a login of another host of the site is from, or a card's expiry and nickname; empty when there is nothing to say. */
  detail: string;
  /** A login kept under another host of the site: it says so, and is filled only when picked. */
  other: boolean;
}

/** What the fill view draws: the rows, and where its card stands inside the view. */
export interface FillShow {
  id: string;
  kind: 'login' | 'card';
  rows: FillRow[];
  card: { x: number; y: number; width: number; height: number };
  above: boolean;
  /** The row the keyboard is on (-1: none). */
  active: number;
  /** The field took the keyboard by a key: the list is simply there (no motion). */
  still: boolean;
}

/** What of a page the send picker sends (main/send-picker.ts). */
export type PickerAction = 'address' | 'picture' | 'point' | 'selection' | 'element' | 'board';

/** One conversation the picker offers: its figure as the sidebar draws it, its title, its program, its mark. */
export interface PickerRow {
  threadId: string;
  title: string;
  /** The agent's program by its preset's name (Claude Code, Codex); '' when it is not known. */
  program: string;
  /** Its figure; null for a conversation without a task (drawn as the agent's tile). */
  figure: { level: FigureLevel; team: number; face: number } | null;
  /** Its mark, as the sidebar's figure shows it: at work, waiting for the user, stopped on an error, quiet. */
  bead: Bead;
  /** The mark its lead holds in the window (renderer/lib/team-hue.ts: one of eight hues, 0 to 7), or null: the ink. */
  tone?: number | null;
  /** A child that stands under its lead (the row above it), as in the sidebar's nest. */
  under?: boolean;
}

/** The conversations of one project folder of the page's space, or of none (`project` false). */
export interface PickerGroup {
  key: string;
  name: string;
  project: boolean;
  /** What the project wears; null: the cube, or no project. */
  icon: ProjectMark;
  rows: PickerRow[];
}

/** One thing the picker can send: a short name beside the row of signs, and what a screen reader and the pointer are told. */
export interface PickerActionView {
  id: PickerAction;
  name: string;
  says: string;
}

/** What the picker view draws, and where its card stands inside the view. */
export interface PickerShow {
  id: string;
  card: { x: number; y: number; width: number; height: number };
  above: boolean;
  /** Where on the card's top (or foot, `above`) it hangs from, in its own points: it comes in from there. */
  ox: number;
  actions: PickerActionView[];
  chosen: PickerAction;
  groups: PickerGroup[];
  /** The conversation it goes to first (the first row): marked, and where Return sends. */
  selected: string | null;
  /** The conversation the pointer on this page is for: pointing goes to it alone. */
  pointOwner: string | null;
  /** The page, in words: for the start row and the picker's name. */
  page: string;
  /** Opened by a key: no motion, and the keyboard's cursor is drawn from the start. */
  still: boolean;
  /** The first row, Ask About This Page: who answers, in words ("Claude Code · Haiku"); null where the page cannot be asked about. */
  chat: { says: string } | null;
  /** What it was opened for: a page (the default), or a board (the start row names it). */
  about?: 'page' | 'board';
}

export interface TerminalItem {
  kind: 'terminal';
  id: string;
  sessionId: string;
  title: string;
  pinned: boolean;
  presetId: string;
  cwd: string;
  /** tmux session to re-attach after a restart (persistent sessions on). */
  tmuxName: string | null;
  /** The conversation it was opened beside (its thread): it stands in that agent's nest in the list. */
  of?: string | null;
  /**
   * More terminals inside this one tab: split right or down, each its own program. Absent or null:
   * the tab is one terminal, its own session.
   */
  panes?: TerminalPanes | null;
}

/** One terminal more inside a terminal tab: its own program, started in the folder of the one it was split from. */
export interface TerminalPane {
  id: string;
  /** '' on disk: a pane gets a session again when Mozel starts, as the tab's own terminal does. */
  sessionId: string;
  cwd: string;
  /** Its tmux session, where sessions persist (Settings › Terminal). */
  tmuxName: string | null;
}

/**
 * A terminal tab split into panes (shared/term-panes.ts): a tree whose leaves are the tab's own id (its own terminal,
 * `sessionId`, `cwd`, `tmuxName` of the tab) and the ids of `list`.
 */
export interface TerminalPanes {
  root: Tree<string>;
  list: TerminalPane[];
  /** The leaf whose terminal has the keyboard: with `view` 'one', the shell shown. */
  focus: string;
  /**
   * How the shells are shown: 'one' at a time under a strip of their names, as Terminal's tabs in
   * one window, in the order of the tree's leaves; 'split' (or absent: a tab saved in an older format) all at once, laid out by
   * the tree.
   */
  view?: ShellView;
}

/** One shell at a time under the strip, or all of them side by side as the tree lays them out. */
export type ShellView = 'one' | 'split';

/**
 * A board (shared/board.ts): one file, drawn in a pane by components/board-pane.ts.
 */
export interface BoardItem {
  kind: 'board';
  id: string;
  /** The file's whole path, as the system writes it. */
  path: string;
  title: string;
  pinned: boolean;
  /** Its own conversation; absent for a board that was never asked. */
  boardChat?: BoardChat | null;
  /** As a page's: the conversation it was last sent to, and whether the user took it out of its tray by hand. */
  sent?: SentTo | null;
  stayPut?: boolean;
}

/**
 * A conversation with an agent, drawn by Mozel itself (shared/agent.ts; docs/decisions/0007-agent-ui.md).
 * The thread is kept by the main process; the tab names it.
 */
export interface AgentItem {
  kind: 'agent';
  id: string;
  threadId: string;
  title: string;
  pinned: boolean;
  presetId: string;
  cwd: string;
  /** The conversation it was branched from (its thread): it stands in that agent's nest in the list. */
  of?: string | null;
  /** Its nest in the project's folder is open (kept across a restart). */
  nestOpen?: boolean;
  /**
   * A quick chat kept as a favorite is shown at its tile, as a page's tab is (shared/home.ts); a project's conversation
   * stays in its folder and its tile leads there.
   */
  favoriteId?: string | null;
  /**
   * A quick chat (a conversation for no project): it stands among the left sidebar's tabs, as a page does, in no
   * folder. A tab whose thread begins with `draft-` is a quick chat not yet begun: its first message
   * begins it (`quick:begin`), and the same tab is then bound to the host's thread.
   */
  quick?: boolean;
}

/** A split saved into Favorites or Bookmarks: re-created from its slots when opened. */
export interface SavedSplit {
  name: string;
  root: Tree<SceneSlot>;
}

/** One member of a saved folder: a tab as a slot, or a split as a saved split. */
export type SavedMember = { kind: 'tab'; slot: SceneSlot } | { kind: 'split'; split: SavedSplit };

/** A folder of tabs saved into Favorites: re-created from its members, in their order, when opened. */
export interface SavedFolder {
  name: string;
  members: SavedMember[];
  /** The project a project folder stands for: opened again, it is that project's folder (absent = a plain folder). */
  root?: string;
}

export interface Favorite {
  id: string;
  /** Empty for a saved split or folder. */
  url: string;
  title: string;
  favicon: string | null;
  split: SavedSplit | null;
  /** A folder of tabs; null for a page or a split. */
  folder: SavedFolder | null;
  /** The space it belongs to; null = it is kept in every space. */
  spaceId: string | null;
}

/** A saved page (or split) in the sidebar's Bookmarks list, optionally inside a named folder. */
export interface Bookmark {
  id: string;
  /** Empty for a saved split. */
  url: string;
  title: string;
  favicon: string | null;
  /** Folder path; nested folders are joined with "/" ("Work/Docs"). */
  folder: string | null;
  split: SavedSplit | null;
  /** The space whose bookmarks it is one of. */
  spaceId: string;
}

/** Pane arrangements of the content area. `single` shows only the active item. */
export type LayoutKind = 'single' | 'columns' | 'rows' | 'triple' | 'grid';


/**
 * A split tree (see shared/layout.ts) plus its leaves in reading order. `itemIds` is derived
 * from `root` and kept in sync by main so the rest of the app can keep asking "which items are
 * shown" without walking the tree.
 */
export interface PaneLayout {
  root: Tree<string>;
  itemIds: string[];
  /** The split this layout belongs to. */
  splitId: string;
}

/**
 * A split is a first-class sidebar entry, like a tab: a named, collapsible block of panes that
 * can be renamed, reordered, put into a folder, saved as a favorite or bookmark, and closed as
 * one. A space may hold several; the one holding the active item is shown (`Space.layout`).
 */
export interface Split {
  id: string;
  name: string;
  root: Tree<string>;
  /** Leaves of `root` in reading order (derived). */
  itemIds: string[];
  collapsed: boolean;
  /** Shown in the Pinned area, like a pinned tab. */
  pinned: boolean;
  /**
   * The favorite this split is the open form of: it was saved there, or opened from there. Its
   * tile shows this split instead of making another; null = none.
   */
  favoriteId: string | null;
}

export type SceneSlot =
  | { kind: 'web'; url: string; title: string }
  | { kind: 'terminal'; presetId: string; cwd: string; title: string }
  | { kind: 'board'; path: string; title: string }
  /** A conversation is not saved with a scene: opened again it is a new one with the same agent in the same folder. */
  | { kind: 'agent'; presetId: string; cwd: string; title: string };


/**
 * A page of a project (each feature opens under the folder, and again from the folder's main page): its overview,
 * its changes and pull requests, its automations. A tab in the project's folder, drawn by the
 * chrome page; one of each a project.
 */
export type ProjectPage = 'home' | 'changes' | 'automations' | 'setup' | 'team' | 'wiki' | 'evals' | 'board' | 'settings';
export const PROJECT_PAGES: readonly ProjectPage[] = ['home', 'changes', 'automations', 'setup', 'team', 'wiki', 'evals', 'board', 'settings'];
export const PROJECT_PAGE_TITLE: Record<ProjectPage, string> = { home: 'Overview', changes: 'Changes', automations: 'Automations', setup: 'Agent setup', team: 'Team', wiki: 'Wiki', evals: 'Evals', board: 'Board', settings: 'Settings' };

export interface ProjectItem {
  kind: 'project';
  id: string;
  /** The project's folder (a folder with a root). */
  groupId: string;
  page: ProjectPage;
  title: string;
  pinned: boolean;
  /**
   * A page of one agent's (its Agent setup), standing in that agent's nest; null or absent for the project's own
   * screen, which is one tab that goes from page to page and stands for the folder's head.
   */
  threadId?: string | null;
}

export type Item = WebItem | TerminalItem | BoardItem | AgentItem | ProjectItem;

/**
 * A view of a space's list (shared/lens.ts): one of its two modes, Browsing (bookmarks and what belongs to no project) or
 * Projects (every project's folder), or the focus on one project; null is everything open.
 */
/** A space's view of its list: a focus on one project (its folder's menu, the lock). There are no modes Browsing and
 * Projects: the sections fold instead. */
export type SpaceLens = { kind: 'project'; groupId: string };

export interface Space {
  id: string;
  name: string;
  /** Short glyph (an emoji or up to two characters) shown before the name; null = none. */
  glyph: string | null;
  /**
   * A ready-made icon (shared/space-icons.ts) its disc wears instead; null = none. A space has an
   * icon or a glyph of its own, never both; with neither its disc shows its first letter.
   */
  icon: SpaceIconId | null;
  /**
   * The space's colours (docs/decisions/0008-one-glass.md): its main colour ('#rrggbb'; null = the
   * built-in palettes, Midnight and Sunny) and its accent, Auto (null) or set by hand. What waits for
   * the user and what cannot be undone are always Auto, made from these two (a space's `attention` and
   * `destroy` in an older state file are ignored).
   */
  colour: string | null;
  accent: AccentSetting | null;
  /** Memory-only session: no cookies, cache or history persisted; web tabs are not saved. */
  private: boolean;
  itemIds: string[];
  activeItemId: string | null;
  projectRoot: string | null;
  /** The split holding the active item, as the stage shows it (derived from `splits`). */
  layout: PaneLayout | null;
  splits: Split[];
  /** Named, collapsible folders in the sidebar; `groupOf` maps an item id *or a split id* to its folder. */
  groups: TabGroup[];
  groupOf: Record<string, string>;
  /** The view its list is shown through; null: everything. Remembered across a restart. */
  lens: SpaceLens | null;
  /** The order its list is shown in (shared/list-order.ts): a view, the arranged order (`itemIds`) stays. Remembered. */
  order: ListOrder;
  /** The sections of its list that are folded away (a press on a rule's sign). Remembered. */
  folds: SectionName[];
}

/** The sections of a space's list, top to bottom: the projects, the bookmarks, the pinned rows, and
 * everything else (what a browser keeps). Each begins with a rule whose sign folds it. */
/** A host's own section (its projects under its mark); one per host Mozel knows of, on while the host is. */
export const HOST_SECTIONS = ['host:t3', 'host:orca'] as const satisfies readonly `host:${AgentHostId}`[];
export type HostSectionName = (typeof HOST_SECTIONS)[number];
export const hostSection = (hostId: AgentHostId): HostSectionName => `host:${hostId}`;
/**
 * The kinds under a host's head in the right sidebar: Orca's
 * Bot teams, Bots and Agents, T3 Code's Agents; each folds by itself, kept with the hosts' folds (`shell.projectFolds`).
 */
export const KIND_SECTIONS = ['host:orca:teams', 'host:orca:bots', 'host:orca:agents', 'host:t3:agents'] as const;
export type KindSectionName = (typeof KIND_SECTIONS)[number];
export const SECTION_NAMES = [...HOST_SECTIONS, 'projects', 'trays', 'bookmarks', 'pinned', 'browsing', ...KIND_SECTIONS] as const;
export type SectionName = (typeof SECTION_NAMES)[number];

export interface TabGroup {
  id: string;
  name: string;
  collapsed: boolean;
  /** The favorite this folder is the open form of, as for a split; null = none. */
  favoriteId: string | null;
  /**
   * The project this folder stands for (a folder on disk, usually a repository's own checkout):
   * the tabs of the tasks given for it gather here, and its head starts a new one. null = a
   * plain folder. Whatever else the user puts into it (pages, boards, terminals) stays a tab
   * like any other.
   */
  root: string | null;
  /**
   * The project whose tray this folder is (its root folder), on the left sidebar under the trays' rule: what that
   * project's agents made and the pages kept for it. Always a folder with no root of its own; absent = a
   * plain folder or a project's folder.
   */
  tray?: string;
  /** A tray's tabs and splits by when each landed in it (ms): the day folder each stands under. */
  landed?: Record<string, number>;
  /** A tray's day folders folded (true) or opened (false) by the user, by `YYYY-MM-DD`; absent: by age. */
  dayFolds?: Record<string, boolean>;
  /** A project's fold in a host's section of its own, by host; a host absent here follows `collapsed`. */
  hostFolds?: Partial<Record<AgentHostId, boolean>>;
  /** The colour its sign is drawn in (shared/mark-colour.ts); absent: the row's ink. A project's mark keeps its own (by its folder on disk). */
  colour?: string;
}

export interface AppStateSnapshot {
  spaces: Space[];
  activeSpaceId: string;
  items: Record<string, Item>;
  /** What the open space shows: the favorites kept in every space, then its own. */
  favorites: Favorite[];
  /** The open space's bookmarks. */
  bookmarks: Bookmark[];
  /** The open space's bookmark folders that are collapsed in the sidebar. */
  collapsedFolders: string[];
  canReopen: boolean;
  /** Item id → when it was last opened or brought to the front (ms): what the list's orders by time read. */
  lastActive: Record<string, number>;
  /** The spaces another window shows: choosing one brings that window to the front. */
  elsewhere?: string[];
  /** The right sidebar's tiles and pinned rows, the profile's; absent in a snapshot made by hand. */
  pinboard?: PinboardEntry[];  /** The projects archived in Mozel's own mark; absent in a snapshot made by hand. */
  archivedProjects?: ArchivedProject[];
}

export interface SiteInfo {
  origin: string;
  secure: boolean;
  permissions: Array<{ permission: string; allowed: boolean }>;
  /** Tracker/ad requests blocked on the current page. */
  blocked: number;
  /** Blocking is switched off for this site. */
  blockingOff: boolean;
  /** A dark stylesheet is forced on this site. */
  dark: boolean;
}

export interface BlockerStatus {
  enabled: boolean;
  builtin: number;
  allowed: string[];
  blockedTotal: number;
}

export interface FileMatch {
  path: string;
  name: string;
}

export type SessionKind = 'shell' | 'agent';
export type SessionStatus = 'running' | 'idle' | 'exited';

/** What Claude Code reported through its hooks (workspace log), when the session is one of its runs. */
export interface AgentState {
  /** thinking = working on a reply; tool = running a tool; waiting = needs the user; done = session ended. */
  phase: 'thinking' | 'tool' | 'waiting' | 'done';
  tool: string | null;
  detail: string | null;
  at: number;
}

/** What tmux says of a pane (`#{alternate_on}`, `#{mouse_any_flag}`, `#{pane_in_mode}`). */
export interface TmuxPaneState {
  alternate: boolean;
  mouse: boolean;
  mode: boolean;
}

export interface PtySessionInfo {
  id: string;
  /** Lent to a conversation's agent (shared/terminal-lend.ts); `lentPaused` while the user has typed in it since. */
  lentTo?: string | null;
  lentPaused?: boolean;
  kind: SessionKind;
  /** Hook-based state when known (Claude Code); null = judged from output activity only. */
  agent: AgentState | null;
  /**
   * The AI CLI that holds the terminal (its command name, e.g. "claude", "codex"), or null: the
   * shell waits at its prompt, or some other program runs. Looked up when the session goes quiet
   * and when hooks report (shared/ai-cli.ts); the reply strip rises for an AI's answer only.
   */
  ai: string | null;
  /** tmux session name when the shell runs inside Mozel's tmux server (survives restarts). */
  tmux: string | null;
  presetId: string;
  title: string;
  cwd: string;
  command: string;
  args: string[];
  pid: number;
  status: SessionStatus;
  exitCode: number | null;
  createdAt: number;
  lastOutputAt: number;
  /** When the current running streak began (ms); equals lastOutputAt when idle. */
  runningSince: number;
  /** When a line was last sent to it (Enter in its terminal, a reply from the strip); 0 = never. */
  lastSubmitAt: number;
  /**
   * The shell itself holds the terminal (it waits at its prompt): true; a program runs in its foreground: false; not
   * known (not looked yet, Windows, ended): null or absent. Looked up when the session goes quiet, as `ai` is.
   */
  atPrompt?: boolean | null;
  /**
   * Inside tmux, the pane's own state (the stream says only tmux's): a program drew on the alternate screen, reads the
   * mouse, or the pane is in tmux's copy mode. Asked of tmux when its output pauses; absent outside tmux and until then.
   * What the terminal's line editing goes by (renderer/components/terminal-editing.ts).
   */
  pane?: TmuxPaneState | null;
  lastLine: string;
  /** The last few visible output lines (Sessions page live tail). */
  tail: string[];
  attached: boolean;
  cols: number;
  rows: number;
}

export interface AgentPreset {
  id: string;
  name: string;
  kind: SessionKind;
  command: string;
  args: string[];
  /** How the program is spoken to (shared/agent.ts `driverOf`); absent = automatic, by the program's name. */
  driver?: PresetDriver;
  /**
   * A profile (Paseo's word): what a conversation with it starts with where nothing else is chosen. Absent: the
   * program's own model, asking first, no plan first.
   */
  model?: string;
  access?: AgentAccess;
  plan?: boolean;
  /** When to use it, in the user's words. An agent that may start tasks sees the profiles that have them, and may choose one by name. */
  use?: string;
  /** Its environment besides the user's own: lines of KEY=value (Settings › Agents); kept in Mozel's settings file as written. */
  env?: string[];
  /** Another account of its program (a settings folder of its own, named in `env`): what the user called it. */
  account?: string;
}

/**
 * The agents Mozel names (not a setting): the login shell, and the two agents a host has a provider for. A task names
 * one by its id; a terminal always opens the login shell.
 */
export const AGENT_PRESETS: readonly AgentPreset[] = [
  { id: 'shell', name: 'Shell', kind: 'shell', command: '', args: [] },
  { id: 'claude', name: 'Claude Code', kind: 'agent', command: 'claude', args: [] },
  { id: 'codex', name: 'Codex', kind: 'agent', command: 'codex', args: [] },
];

/** An agent Mozel knows by name, as the desk shows it: whether its program is on this machine, and the preset that starts it. */
export interface KnownAgent {
  id: string;
  name: string;
  command: string;
  found: boolean;
  presetId: string | null;
  /** The line that installs it, for one that is not on this machine (shared/agent-setup.ts); null when Mozel knows none. */
  install: string | null;
}

/** The link to T3 Code as Settings › Agents shows it (main/t3/link.ts): every host's shape (shared/agent-hosts.ts). */
export type T3LinkState = AgentHostState;

/** A conversation as a page begins to show it: the thread, and what its agent can do and offers. */
export interface AgentView {
  thread: AgentThread;
  /** The number of the last event that is already in `thread`. */
  seq: number;
  capabilities: AgentCapabilities;
  catalog: AgentCatalog;
  /** The preset's name. */
  agent: string;
}

/** What a new task would be for (the composer of the Tasks page). */
/**
 * What the review is told of a task's pull request: whether the host's program is there at all,
 * whether the call went well (and the program's own words when it did not), and the pull request
 * as it stands, null when the branch has none.
 */
export interface TaskPullRequest {
  available: boolean;
  ok: boolean;
  message: string;
  pr: PullRequest | null;
}
/**
 * The pointer that marks elements of a page for a conversation (shared/page-element.ts), as the
 * page is told of it: which page, for whom, how many marks its next message has, and whether a
 * press on the page marks now (the pointer is on) or the marks only wait for their message.
 */
export interface MarksView {
  itemId: string;
  threadId: string;
  title: string;
  count: number;
  pointing: boolean;
}
/** Mozel's browser tools for T3 Code's agents, as Settings shows them (decision 0015 D2). */
export interface BridgeState {
  /** The switch. */
  on: boolean;
  /** The bridge Mozel wrote into its profile (with ~ for the home folder); null until the switch was on with the door open. */
  script: string | null;
  /** For each agent: the lines to paste, the file Mozel writes on Write (with ~), and whether the entry is there. */
  agents: Array<{ id: 'claude' | 'codex'; name: string; lines: string; file: string; entry: 'none' | 'ours' | 'other' | 'unreadable' }>;
}

/** A lent tab an agent drives now. */
export interface DrivenTab {
  itemId: string;
  threadId: string;
  /** The conversation's title. */
  title: string;
  /** The agent's program by its name ("Claude", "Codex"), as the bar says it; '' where Mozel does not know it. */
  agent?: string;
  /** The team hue its cursor, the pane's rim and the bar wear (0 to 7, `--team-N`). */
  tone?: number;
  /** The user took the tab over (Take Over): the agent waits, the user's pointer and keyboard reach the page. */
  paused?: boolean;
}

/** The door as the page is told of it (shared/door.ts): whether it is open and at which port. */
export interface DoorView {
  open: boolean;
  port: number | null;
}
/** A task that comes again, as the page is told of it: the rule, and the time it is next due. */
export type ScheduleView = Schedule & { next: number };
/** A script's own key: its plain name, as the project or the user names it, and the key. */
export interface ScriptKey {
  name: string;
  key: string;
}

export interface TaskContext {
  /** The folder: the one asked about, else the open project's; null when there is neither. */
  folder: string | null;
  /** Whether that folder is in a Git repository, the branch it is on, and whether it has a commit to start a worktree from. */
  repository: boolean;
  branch: string | null;
  canIsolate: boolean;
  /** The presets that start an agent. */
  presets: AgentPreset[];
  /** Where the tasks without a project have their folders: the folder in front is such a task's project when it is this one. */
  scratch: string;
  /** What the last task was started with: the card begins with it (the agent, where it works, its leave, its model). */
  last: TaskLast | null;
}

/** The choices of a task's start that are remembered for the next one. */
export interface TaskLast {
  presetId: string;
  isolation: 'worktree' | 'local';
  access: 'supervised' | 'accept-edits' | 'auto' | 'full' | null;
  plan: boolean;
  model: string | null;
  /** The agent chosen on the desk's chip: host, provider, model, effort; absent or null: the host's own default. */
  agent?: AiChoice | null;
}

export interface PermissionPrompt {
  requestId: string;
  itemId: string | null;
  origin: string;
  permission: string;
  detail: string | null;
  /** The answer may be kept for this origin (never in a private space, never for a one-time permission). */
  rememberable: boolean;
}

export interface ExternalPrompt {
  requestId: string;
  itemId: string | null;
  url: string;
  /** The page that wants to hand the link to another app; 'typed' when the user typed it. */
  origin: string;
  /** The answer may be kept for this origin and scheme (never in a private space). */
  rememberable: boolean;
}

export type DownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted';

export interface DownloadInfo {
  id: string;
  filename: string;
  url: string;
  savePath: string;
  totalBytes: number;
  receivedBytes: number;
  state: DownloadState;
  startedAt: number;
}

/** An open issue of a project, as its host (or Linear, by its name) gives it: a task's card begins from one. */
export interface ProjectIssue {
  number: number;
  /** Linear's own name of it (ENG-12); GitHub's is its number. */
  name?: string;
  title: string;
  body: string;
  url: string;
}

export interface AppInfo {
  version: string;
  /** The folder new boards go into (Settings › Terminal › Boards folder, else Mozel's own), as it was at start. */
  notesDir?: string;
  electron: string;
  chrome: string;
  node: string;
  homeDir: string;
  dev: boolean;
  /** Running from a built .app (signing, updates and default-browser registration need it). */
  packaged: boolean;
  /** The previous run did not quit cleanly (crash log has the details). */
  uncleanExit: boolean;
  /** Another origin that counts as the Chrome Web Store: a test's own server. Null in a build that ships. */
  storeBase: string | null;
  /** Where quick chats (tasks without a project) have their folders: a task whose project is this folder is one. */
  scratch: string;
  /** The stable channel's feed this build reads (baked in by scripts/package.mjs; the default from source). */
  stableFeed: string;
}

export interface PerfReport {
  /** Milliseconds since process start: ready, window-shown, chrome-loaded, state-restored, first-render. */
  marks: Record<string, number>;
  processes: Array<{ type: string; name: string; memoryMB: number; cpu: number }>;
  totalMB: number;
}

/**
 * Where the updater stands (main/updater.ts). `off`: automatic checks are off; Check now still works. `idle`: checked,
 * nothing to fetch; `latest` is the feed's current release when it is not this build (Squirrel would not move to it).
 */
export type UpdateStatus =
  | { phase: 'off' }
  | { phase: 'unavailable'; reason: string }
  | { phase: 'idle'; checkedAt: number | null; latest: string | null }
  | { phase: 'checking' }
  | { phase: 'downloading'; version: string | null }
  | { phase: 'ready'; version: string }
  | { phase: 'error'; message: string };

export type ThemeSetting = 'system' | 'light' | 'dark';
/** One hue for active states (rings, selection, the active row); 'mono' keeps the chrome grey. */
export type AccentSetting = 'mono' | 'blue' | 'violet' | 'green' | 'amber' | 'rose';
/**
 * The colour of what waits for the user (the mark on a tab, a space's disc and the reply strip,
 * the count on the Agents button): Auto (made from the main colour, shared/scheme.ts
 * `autoAttention`), a hue of its own, or the accent's.
 */
export type AttentionSetting = 'auto' | 'amber' | 'red' | 'violet' | 'blue' | 'green' | 'accent';
export const ATTENTIONS: readonly AttentionSetting[] = ['auto', 'amber', 'red', 'violet', 'blue', 'green', 'accent'];
/** The colour of what cannot be undone (the button and sign of a question that destroys): Auto is a red that reads on the colour. */
export type DestroySetting = 'auto' | 'red' | 'rose' | 'amber';

/**
 * What the chrome's colours are made from right now (the active space's choice, else the
 * Appearance settings). Every chrome page builds its scheme from this (shared/scheme.ts).
 */
export interface SchemeChoice {
  /** The main colour, '#rrggbb'; null = the stylesheet's own palettes (Midnight, Sunny). */
  seed: string | null;
  accent: AccentSetting;
  attention: AttentionSetting;
  destroy: DestroySetting;
}
export const ACCENTS: readonly AccentSetting[] = ['mono', 'blue', 'violet', 'green', 'amber', 'rose'];

export type TerminalPalette = 'muted' | 'standard' | 'mono';

/**
 * Terminals (Settings › Terminal): one font, one size and one palette. The palette also colours code in a review's diff
 * (renderer/lib/code-colours.ts).
 */
export interface TerminalSettings {
  fontFamily: string;
  fontSize: number;
  /** The colours of what a program writes and of code. The ground is the glass, in the colour of the space (renderer/lib/term-look.ts). */
  palette: TerminalPalette;
  /** Run shells inside Mozel's own tmux server so they survive an app restart. */
  persistSessions: boolean;
  /**
   * Where a new terminal starts: 'home', 'project' (the project in front, else home), or a
   * folder's absolute path. A terminal opened from a project ("Terminal here") starts in that project all the same.
   */
  startIn: string;
}

export const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = {
  fontFamily: '"SF Mono", Menlo, Monaco, monospace',
  fontSize: 12.5,
  palette: 'muted',
  persistSessions: true,
  startIn: 'home',
};

/** What a terminal draws with that is no setting: fixed values. */
export const TERMINAL_FIXED = { lineHeight: 1.25, cursorStyle: 'bar', cursorBlink: true, scrollback: 5000, copyOnSelect: false } as const;

/**
 * How the chrome was left: kept by main, because the chrome page's own storage lives in memory
 * and is gone at quit. `sidebar`: whole, folded to the rail of icons, or put away.
 */
export interface ShellLayout {
  sidebar: 'full' | 'rail' | 'hidden';
  /** Points; SIDEBAR_MIN to SIDEBAR_MAX. */
  sidebarWidth: number;
  /** The bookmarks card in the sidebar is unfolded. */
  bookmarksOpen: boolean;
  /** Every favorite shows. Folded (the default), the tiles keep to two rows and the last one stands for the rest. */
  favoritesOpen: boolean;
  /** The width of a page's conversation panel (shared/page-chat.ts `PAGE_CHAT_WIDTH`), points. */
  pageChatWidth: number;
  /**
   * The right sidebar, where the projects are (the same in every space): pinned or put away, and its width
   * (SIDEBAR_MIN to SIDEBAR_MAX). It is the
   * window's, not a space's: so are the sections of its list that are folded away (`projectFolds`, the hosts' and the cube's).
   */
  projects: 'full' | 'hidden';
  projectsWidth: number;
  projectFolds: SectionName[];
  /**
   * The width of the Git panel (a task's review drawer, opened by the branch chip), points, as its
   * left edge was dragged (REVIEW_WIDTH); null until it was: the drawer's own width for the window then.
   */
  reviewWidth: number | null;
}
/** The Git panel's width as it may be kept; the window narrows it further, so that the stage keeps REVIEW_STAGE_KEEP. */
export const REVIEW_WIDTH = { min: 320, max: 1400 } as const;
export const REVIEW_STAGE_KEEP = 360;
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 280;

export interface Settings {
  /** Not a preference page's business: the renderer reports it (`shell:set`) and gets it back at start. */
  shell: ShellLayout;
  searchTemplate: string;
  theme: ThemeSetting;
  accent: AccentSetting;
  /** The main colour of the chrome ('#rrggbb'); null = the built-in palettes (Midnight, Sunny). */
  colour: string | null;
  /** Hosts that get a dark stylesheet forced on them. */
  darkSites: string[];
  /** System-wide shortcut that brings Mozel forward with the palette open; null = off. */
  summonShortcut: string | null;
  /** The system-wide key of the field over any app (main/float.ts); null: none. */
  floatShortcut: string | null;
  /** The system-wide key that takes the window in front and brings up that field with it; null: none. */
  windowShotShortcut: string | null;
  /** Scripts with a key of their own: run beside the conversation in front, in its project (main/menu.ts). */
  scriptKeys: ScriptKey[];
  /** Where boards are kept (and older notes); null = the app's own notes folder. */
  notesDir: string | null;
  /** Links from other apps: a little window first, or straight into a tab. */
  externalLinks: 'little' | 'tab';
  /** Which key sends a message: Return (⇧Return is a new line), or ⌘Return (Return is a new line). */
  agentSendKey: 'return' | 'command-return';
  /** The review shows a diff with the two sides beside each other (else in one column). */
  reviewSplit: boolean;
  /** The review leaves out changes of whitespace alone. */
  reviewIgnoreSpace: boolean;
  /**
   * The small requests a conversation's own agent is asked with the lightest model it lists (one switch for the
   * three): a task's name after its first turn (main/task-names.ts), a heading and a sentence of each turn the
   * score shows (main/score-notes.ts), and a guess at the user's next message (Claude Code's own small request after a
   * turn). Off: nothing is asked; a task is named by the user's first line, the score uses the user's words.
   */
  lightModel: boolean;
  /**
   * A legacy setting: who answered questions about a page (a preset of Mozel's own and a model). Read from an older file
   * once, into `mozelAi.uses.page`; not shown or used otherwise (shared/page-chat.ts `pageChatAgent` stays for the engine's own rows).
   */
  pageChat: PageChatSetting;
  /**
   * The AI Mozel itself asks (shared/mozel-ai.ts): a host's provider and model as the default, and a
   * choice of its own for each use that differs (page questions, dashboard widgets, helpers, one-shot asks).
   */
  mozelAi: MozelAiSettings;
  /**
   * Mozel's conversations go through T3 Code (docs/decisions/0014-t3-code.md): T3's projects and threads stand in the
   * sidebar, are held in Mozel's own conversation and stay in step with T3's own clients; T3 keeps the agents' settings.
   * Off: Mozel's own engine, as before.
   */
  t3: boolean;
  /** Mozel's conversations may go through Orca too: its repositories and chats as projects and rows, held in Mozel's own conversation. */
  orca: boolean;
  /** The Mac does not go to sleep while an agent is at work. */
  agentsAwake: boolean;
  /**
   * The program on this machine that writes speech down, as a command line (shared/voice.ts); ''
   * = none, and no dictation. The sound file's path stands where `{file}` does, or at the end.
   */
  dictation: string;
  /** Scripts of the user's own for projects (shared/tasks.ts `OwnScript`). */
  ownScripts: OwnScript[];
  /** Each project's own variables (shared/project-env.ts): kept here, for its folder, never in the project. */
  projectEnv: ProjectEnv[];
  /** What each project's trays on the left keep (shared/trays.ts): older pages go to History › Archived. */
  trayKeep: TrayKeep[];
  /** The door is open: a way in on this machine only, for Mozel's tools for agents (shared/door.ts). Closed unless the user opens it. */
  door: boolean;
  /**
   * Mozel's tools for the agents T3 Code and Orca run (decision 0015 D2): their bridge (main/mozel-bridge.ts) comes through
   * the door, which they open when they are turned on; an agent drives only the tabs the user lent to its conversation.
   * Off unless the user turns it on.
   */
  t3Browser: boolean;
  /** Updates: whether to check by itself, and an alpha feed kept from an earlier build until stable catches up (shared/updates.ts). */
  updates: UpdateSettings;
  terminal: TerminalSettings;
  /** null = the system Downloads folder. */
  downloadsDir: string | null;
  askWhereToSave: boolean;
  /** Hours a web tab may stay untouched before it is archived; 0 = never. */
  archiveAfterHours: number;
  /** A settled task's worktree is let go after this many days settled, where nothing in it would be lost (0: kept). */
  clearSettledAfterDays: number;
  /** Where tasks' worktrees are made (null: Mozel's own folder). */
  worktreeDir: string | null;
  /** Every folder worktrees were made in (kept by main): a worktree is only ever removed from one of these. */
  worktreeDirsUsed: string[];
  notifications: NotificationSettings;
  /** restore = everything as left; fresh = archive the open web tabs at start. */
  startup: 'restore' | 'fresh';
  /** host → percent, remembered when the user zooms a page. */
  siteZoom: Record<string, number>;
  /** Chrome UI zoom in percent (90–150). */
  uiScale: number;
  /** The glass the chrome is made of: how much of the desktop shows through it (shared/material.ts). */
  material: MaterialSettings;
  /** How the dashboard draws its widgets (shared/dash-styles.ts); its colours stay the space's. */
  dashboardStyle: DashStyle;
  /** The dashboard's own name, given by the user on its row (empty: "Dashboard"; `dashboardName` in shared/dash-styles.ts). */
  dashboardName: string;
  /** Cancel requests to known tracking and advertising hosts. */
  blockTrackers: boolean;
  /** A video that plays with sound goes into a window of its own when its tab is left, and comes back with the tab. */
  autoPip: boolean;
  /** Extensions from the Chrome Web Store are asked about newer versions once a day (their ids go to Google's update service). */
  extensionUpdates: boolean;
  /** The keys the user gave to commands: the whole list for each command that differs from how it came (shared/commands.ts). */
  shortcuts: Record<string, string[]>;
}

export interface PermissionDecision {
  origin: string;
  permission: string;
  allowed: boolean;
}

/** A remembered answer about links only another app can open: for one origin and one scheme. */
export interface ExternalDecision {
  origin: string;
  scheme: string;
  allowed: boolean;
}

export interface MozelBridge {
  invoke<K extends InvokeChannel>(channel: K, ...args: InvokeArgs<K>): Promise<InvokeResponse<K>>;
  on<K extends EventChannel>(channel: K, listener: (payload: EventPayloads[K]) => void): () => void;
  /** What main knew when the page was created, so that its first paint is right. */
  boot: { scheme: SchemeChoice | null; shell: ShellLayout | null };
  /** Absolute path of a dropped File (Electron's webUtils); '' when unavailable. */
  pathForFile(file: File): string;
  /** A File dropped on a project's icons becomes its picture: the preload asks Electron for its path (a File the page made has none). */
  dropProjectIcon(groupId: string, file: File): Promise<PictureOutcome>;
}

export interface NotificationSettings {
  /** macOS notification when an agent session finishes while out of view. */
  agentDone: boolean;
  /** A strip under the page when a session needs you, to answer without leaving the page. */
  replyBar: boolean;
  /** A conversation's agent asks something (an approval, a question, a secret) while out of view. */
  agentAsks: boolean;
  /** A conversation's turn stopped on an error while out of view. */
  agentFailed: boolean;
  /** The sound a notification makes: the system's own, one of macOS's by name, or none. */
  sound: NotificationSound;
}

/** The sounds a notification may make (macOS's own, by the names its Sound settings give them). */
export const NOTIFICATION_SOUNDS = ['default', 'none', 'Glass', 'Ping', 'Pop', 'Purr', 'Submarine', 'Tink', 'Hero', 'Funk', 'Bottle', 'Frog', 'Morse', 'Blow', 'Basso', 'Sosumi'] as const;
export type NotificationSound = (typeof NOTIFICATION_SOUNDS)[number];

export const DEFAULT_NOTIFICATIONS: NotificationSettings = { agentDone: true, replyBar: true, agentAsks: true, agentFailed: true, sound: 'default' };
/**
 * What notifies that is no setting (fixed values): a terminal's bell out of view notifies,
 * the Dock icon carries the count of what waits, and the reply strip stays ten seconds.
 */
export const NOTIFICATION_FIXED = { bell: true, dockBadge: true, replySeconds: 10 } as const;

/** One thing Mozel told the user while they looked elsewhere, kept in the inbox (newest first). */
export interface InboxEntry {
  id: string;
  at: number;
  kind: 'done' | 'asks' | 'failed' | 'bell';
  title: string;
  body: string;
  read: boolean;
}

export type ReaderRun = { text: string; href?: string; b?: boolean; i?: boolean; code?: boolean };
export type ReaderBlock =
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; runs: ReaderRun[] }
  | { t: 'pre'; text: string }
  | { t: 'quote'; text: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'img'; src: string; alt: string; caption: string }
  | { t: 'hr' };

export interface ReaderArticle {
  title: string;
  byline: string;
  site: string;
  url: string;
  words: number;
  blocks: ReaderBlock[];
}

export interface TabPreview {
  image: string | null;
  title: string;
  url: string;
}

export interface ArchivedTab {
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  spaceId: string;
  archivedAt: number;
}

/**
 * A project put in the right sidebar's Archived: out of the list, nothing closed or deleted (its
 * folder, tabs, conversations and files stay as they were). Kept by Mozel for a project no host archives itself (Orca,
 * a folder of Mozel's own); T3's archived projects are T3's (`AgentHost.archivedProjects`).
 */
export interface ArchivedProject {
  root: string;
  name: string;
  archivedAt: number;
  /** The right sidebar's section it is archived in: a host's id, or null for Mozel's own; absent (an older mark), every section. */
  hostId?: string | null;
}

/** What the right sidebar's Archived holds, worked out by main from Mozel's marks and the hosts' lists. */
export interface ArchiveArea {
  /**
   * The projects out of the list: archived (in Mozel or in their host), or `away`, a host's project whose folder was
   * taken out (dissolved or closed): Unarchive gives it its folder.
   */
  projects: Array<{ root: string; name: string; hostId: string | null; at: number; away: boolean; all?: boolean }>;
  /** The hosts' archived conversations, by project (their root), the newest first. */
  threads: Array<{ threadId: string; title: string; root: string; at: number; hostId: string }>;
  /** The host-less folders retired by the once-only tidy: not shown on the left (their roots). */
  retired?: string[];
}

/** A quick chat that went as a page goes (History › Archived): settled, to be brought back. */
export interface ArchivedChat {
  threadId: string;
  taskId: string;
  title: string;
  /** What it said last, in a line. */
  lastSaid: string;
  /** Its lead's colour (its figure). */
  team: number;
  archivedAt: number;
}

export type DropZone = 'left' | 'right' | 'top' | 'bottom';

/** An unpacked extension folder Mozel knows about (loaded or not). */
export interface ExtensionSummary {
  path: string;
  enabled: boolean;
  /** Chromium id once loaded; null when disabled or failed. */
  id: string | null;
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  /** data: URL of the action or extension icon, read from disk by main. */
  icon: string | null;
  hasPopup: boolean;
  /** It has a button (an action in its manifest), with a popup or without. */
  hasAction: boolean;
  /** What its button's badge says now (a few characters; '' for none). */
  badge: string;
  title: string;
  /** Comma-separated API permissions and host patterns from the manifest. */
  permissions: string;
  hostPermissions: string;
  error: string | null;
  /** Its id in the Chrome Web Store when it came from there; null for a folder the user picked. */
  storeId: string | null;
  /** What it can do, in words (shared/webstore.ts), and the parts of Chrome it asks for that Mozel lacks. */
  can: string[];
  missing: string[];
  /** A newer version that waits because it asks for more: what more. */
  update: { version: string; more: string[] } | null;
}

/** An extension installed in another browser's profile on this Mac (main/browser-extensions.ts). */
export interface BrowserExtension {
  /** Its id, the same in the Chrome Web Store. */
  id: string;
  name: string;
  /** data: URL of its icon, read from its folder there. */
  icon: string | null;
  version: string;
  /** It came from the Chrome Web Store, so Mozel can add it from there. */
  store: boolean;
  /** Turned on in that browser. */
  enabled: boolean;
  /** Why Mozel cannot add it, in words; null when it can. */
  why: string | null;
}

/** What an import of another browser's bookmarks brought (main/browser-import.ts). */
export interface BookmarkImportResult {
  imported: number;
  folders: number;
  /** Favorites added (Arc's). */
  favorites: number;
  /** Spaces made for it (Arc's), by name. */
  spaces: string[];
  /** The one folder, named after the browser, it went into when a folder of the user's own had the name of one of its folders. */
  into: string | null;
  /** How many of what came wear their site's icon. */
  icons: number;
}

export type UiCommand =
  /** The desk, for a task without a project: a quick chat (the sidebar's menu of new things). */
  | 'new-quick-chat'
  /** New Project: its sheet, from the palette. */
  | 'new-project'
  /** The desk, opened (not toggled): the sidebar's menu of new things. */
  | 'new-task'
  /** The desk where a project is chosen and its agent started (⌘T's Agent tile). */
  | 'new-agent'
  /** A bookmark folder named in the bookmarks' section (the menu of its rule). */
  | 'new-bookmark-folder'
  | 'toggle-sidebar'
  /** The right sidebar, where the projects are. */
  | 'toggle-projects'
  /** A sidebar shown or hidden as an agent asked and the user allowed (decision 0018): nothing happens where it is so already. */
  | 'show-sidebar'
  | 'hide-sidebar'
  | 'show-projects'
  | 'hide-projects'
  | 'toggle-agents'
  | 'toggle-wall'
  /** The score of the project in front opens, or folds into its row. */
  | 'toggle-score'
  | 'toggle-tasks'
  | 'toggle-review'
  | 'toggle-history'
  | 'toggle-bookmarks'
  | 'toggle-settings'
  | 'find'
  | 'clear-terminal'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'toggle-focus'
  | 'toggle-reader'
  | 'bookmark-page'
  | 'focus-content'
  /** In a terminal: a command asked for in words (shared/term-command.ts). */
  | 'ask-command'
  /** ⌘J: the reply strip for the next session that needs the user. */
  | 'reply-next'
  /** ⇧⌘J: the same strip, opened into the sheet with the whole answer (or that sheet folded again). */
  | 'reply-read'
  /** Dictation into the conversation in front begins, or ends and is written down (shared/voice.ts). */
  | 'dictate'
  /** The conversation in front: its request allowed or denied, the turn before or after, its model's menu. */
  | 'agent-allow'
  | 'agent-deny'
  | 'agent-turn-back'
  | 'agent-turn-on'
  | 'agent-model'
  /** Window › Downloads: the list of downloads at the foot of the sidebar, unfolded. */
  | 'show-downloads'
  /**
   * An item was asked for where the chrome's own controls were not used (main's `item:activate`, a notification): a page
   * that covers the stage (the dashboard, Settings, the Wall, the desk) steps aside, also when that item was in front
   * already, behind the page, so that nothing in the snapshot changed.
   */
  | 'show-stage';

/** The pages of Settings the menu bar opens it at (a heading of the page, when one is named, is scrolled into view). */
export type SettingsPage = 'General' | 'Privacy' | 'Passwords' | 'Extensions' | 'Shortcuts' | 'About';

export interface HistoryEntry {
  url: string;
  title: string;
  lastVisit: number;
  visits: number;
}

export type PaletteMode = 'new' | 'current';

export type PaletteCommand =
  | 'new-terminal'
  | 'new-board'
  | 'new-agent-claude'
  | 'agents'
  | 'wall'
  | 'score'
  | 'tasks'
  | 'task-review'
  | 'settle'
  | 'reply'
  | 'reply-read'
  | 'history'
  | 'bookmarks'
  | 'settings'
  | 'toggle-sidebar'
  | 'toggle-projects'
  | 'split-right'
  | 'lens-project'
  | 'lens-all'
  | 'layout-single'
  | 'layout-columns'
  | 'layout-rows'
  | 'layout-triple'
  | 'layout-grid'
  | 'layout-tidy'
  | 'reopen-closed'
  | 'new-space'
  | 'new-space-tab'
  | 'new-private-space'
  | 'new-window'
  | 'new-private-window'
  | 'space-colour'
  | 'theme-system'
  | 'theme-light'
  | 'theme-dark'
  | 'clear-history'
  | 'tab-close'
  | 'tab-pin'
  | 'tab-mute'
  | 'tab-duplicate'
  | 'tab-favorite'
  | 'tab-copy-url'
  | 'tab-copy-markdown'
  | 'tab-open-external'
  | 'tab-pip'
  | 'tab-reload'
  | 'tab-reader'
  | 'tab-chat'
  | 'tab-mark'
  | 'tab-pdf'
  | 'tab-capture'
  | 'tab-popout'
  | 'tab-bookmark'
  | 'tab-fill-password'
  | 'tab-save-password'
  | 'generate-password'
  /** The desk for a quick chat, with the keyboard in its field (⌘T's Quick Chat tile). */
  | 'new-quick-chat'
  /** The desk where a project is chosen (⌘T's Agent tile). */
  | 'new-agent'
  /** New Project. */
  | 'new-project';

export type PaletteAction =
  | { kind: 'url'; url: string }
  | { kind: 'search'; query: string }
  | { kind: 'copy'; text: string }
  | { kind: 'item'; itemId: string }
  | { kind: 'split'; splitId: string }
  | { kind: 'bookmark'; bookmarkId: string }
  /** A favorite that is a split or a folder: shown if it is open, made again if not. */
  | { kind: 'favorite'; favoriteId: string }
  | { kind: 'reopen'; itemId: string }
  /** Something said in a conversation with an agent: its tab comes to the front with Find on the words. */
  | { kind: 'said'; itemId: string; entry: string; query: string }
  /** What was said in a settled conversation: taken, the conversation comes back among the tabs, there. */
  | { kind: 'settled'; threadId: string; entry: string; query: string }
  /** What was said in a thread of T3 Code's (its own search): the thread comes to the front, back from settled if need be, with Find on the words. */
  | { kind: 't3-said'; threadId: string; query: string }
  /** A script of the user's own for the project of a conversation: run in a terminal beside it. */
  | { kind: 'script'; itemId: string; scriptId: string }
  /** A new quick chat, begun with these words as its first message (⌘T's "Ask in a new Quick Chat"). */
  | { kind: 'ask'; words: string }
  | { kind: 'command'; command: PaletteCommand };

export type PaletteIcon = 'globe' | 'search' | 'terminal' | 'code' | 'bot' | 'history' | 'command' | 'star' | 'bookmark' | 'layout' | 'calc' | 'suggest' | 'board' | 'chat' | 'task';

export interface PaletteAnswer {
  results: PaletteResult[];
  /** Inline completion for the typed text (a host from history or favorites), or null. */
  completion: string | null;
  /** Whether main will answer `palette:suggest` for this query (words, suggestions on). */
  suggestable: boolean;
  /** Where the suggestions go when they come: after the new things and the open items. */
  suggestAt: number;
}

export interface PaletteResult {
  id: string;
  title: string;
  subtitle: string;
  icon: PaletteIcon;
  action: PaletteAction;
  /** One of the empty field's row of new things: shown as a tile with this one word. */
  tile?: string;
  /** The site's icon (a data address), drawn in place of the kind's sign where one was seen. */
  favicon?: string;
}

// ---------------------------------------------------------------------------
// Invoke channels: renderer -> main (request schema + response type)
// ---------------------------------------------------------------------------

/**
 * What an id looks like (Mozel makes UUIDs). The three names that mean something on every object
 * are no ids: used as a key of a plain object, `__proto__` would replace its prototype.
 */
export const ID_PATTERN = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z0-9_-]+$/;
const id = v.string({ min: 1, max: 64, pattern: ID_PATTERN });
/** Move Up and Move Down in a row's menu: which the row's place allows; the answer names `token`. */
const orderMenu = v.object({ token: v.string({ min: 1, max: 64, pattern: ID_PATTERN }), up: v.boolean(), down: v.boolean(), keys: v.optional(v.boolean()) });
/** The colours and the face a Mermaid diagram is drawn with (main/diagrams.ts `DIAGRAM_VARS`), as the page reads them. */
const diagramVars = v.object({
  background: v.optional(v.string({ max: 200 })),
  primaryColor: v.optional(v.string({ max: 200 })),
  primaryTextColor: v.optional(v.string({ max: 200 })),
  primaryBorderColor: v.optional(v.string({ max: 200 })),
  secondaryColor: v.optional(v.string({ max: 200 })),
  tertiaryColor: v.optional(v.string({ max: 200 })),
  lineColor: v.optional(v.string({ max: 200 })),
  textColor: v.optional(v.string({ max: 200 })),
  noteBkgColor: v.optional(v.string({ max: 200 })),
  noteTextColor: v.optional(v.string({ max: 200 })),
  fontFamily: v.optional(v.string({ max: 200 })),
});
/**
 * What of a conversation is saved as a file (shared/chat-save.ts): named by where main finds it
 * (a picture the user sent, one of the folder, one of the web, a change or a plan of a call), or given whole and capped
 * (a block of code, a diagram's words, a table's cells). Never a path to write to: the save dialog in main says that.
 */
const chatSaveWhat = v.union([
  v.object({ kind: v.literal('attachment'), name: v.string({ min: 1, max: 140 }) }),
  v.object({ kind: v.literal('picture'), path: v.string({ min: 1, max: 4096 }) }),
  v.object({ kind: v.literal('web-picture'), url: v.string({ min: 9, max: 4096, pattern: /^https:\/\/[^\s]+$/ }) }),
  v.object({ kind: v.literal('code'), lang: v.string({ max: 40, pattern: FENCE_LANG }), text: v.string({ min: 1, max: SAVE_TEXT_MAX }) }),
  v.object({ kind: v.literal('diagram'), format: v.enum(['svg', 'png']), code: v.string({ min: 1, max: 50_000 }), dark: v.boolean(), vars: diagramVars }),
  v.object({ kind: v.literal('entry'), part: v.enum(['diff', 'plan']), entryId: v.string({ min: 1, max: 300 }) }),
  v.object({ kind: v.literal('table'), rows: v.array(v.array(v.string({ max: SAVE_TABLE_CELL }), { max: SAVE_TABLE_COLS }), { max: SAVE_TABLE_ROWS }) }),
]);
export type ChatSaveWhat = Infer<typeof chatSaveWhat>;
/** A widget's id, and a part of the board (a widget, or the Launcher). */
const widgetId = v.string({ min: 3, max: 42, pattern: /^w-[a-z0-9-]{1,40}$/ });
const widgetPart = v.string({ min: 3, max: 42, pattern: /^(launcher|w-[a-z0-9-]{1,40})$/ });
/** A cell of the dashboard as a window draws it: a column and a row on a grid of `columns` columns. */
const dashCell = v.object({ col: v.number({ int: true, min: 0, max: 11 }), row: v.number({ int: true, min: 0, max: 399 }), columns: v.number({ int: true, min: 1, max: 12 }) });
/** A row of a to-do or calendar widget, by the key it was shown with (shared/agenda.ts). */
/** A gallery's preset: Mozel's dashboard (p-…) or widget (w-… of its own, t-… ready-made), or the user's own (d-u-…, c-u-…, d-last). */
const presetId = v.string({ min: 3, max: 42, pattern: /^(p-[a-z]{1,20}|t-[a-z-]{1,30}|w-[a-z0-9-]{1,40}|d-u-[a-z0-9]{8}|c-u-[a-z0-9]{8}|d-last)$/ });
const symbols = v.array(v.string({ min: 1, max: 16, pattern: /^\^?[A-Z0-9][A-Z0-9.=-]{0,14}$/ }), { max: 8 });
const agendaKey = v.string({ min: 3, max: 300, pattern: /^(r|o|e|oe|a):[^|\s]{1,255}(\|[0-9TZ:.+-]{10,40})?$/ });
const hexColour = v.string({ min: 7, max: 7, pattern: /^#[0-9a-fA-F]{6}$/ });
const dimension = v.number({ min: 0, max: 32768 });
/**
 * A place in the window: may stand left of or above it while something slides the content aside (the right sidebar's peek
 * moves the stage by its width to the left), so it is bounded both ways, unlike a size.
 */
const position = v.number({ min: -32768, max: 32768 });
/** One choice of Mozel's own AI (shared/mozel-ai.ts): a host's provider instance, its model and effort; null for a use means "the same as the default". */
const aiChoiceSchema = v.object({ hostId: v.enum(HOST_IDS), instanceId: v.string({ min: 1, max: 120 }), model: v.nullable(v.string({ min: 1, max: 120 })), effort: v.nullable(v.string({ min: 1, max: 120 })) });
const aiUsesSchema = v.object(Object.fromEntries(AI_USES.map((use) => [use, v.optional(v.nullable(aiChoiceSchema))])) as Record<AiUse, Schema<Infer<typeof aiChoiceSchema> | null | undefined>>);

/** A sign's colour (shared/mark-colour.ts): a team hue's name or a hex colour. */
const markColourValue = v.string({ min: 4, max: 7, pattern: /^(?:team-[0-7]|#[0-9a-fA-F]{6})$/ });

export const invokeSchemas = {
  'state:get': v.void(),
  'app:info': v.void(),
  'settings:get': v.void(),
  // What a page may change. A change that names a key not listed here is refused whole; src/main/settings-import.ts
  // takes its keys from the same schema.
  'settings:set': v.object({
    theme: v.optional(v.enum(['system', 'light', 'dark'])),
    accent: v.optional(v.enum(['mono', 'blue', 'violet', 'green', 'amber', 'rose'])),
    colour: v.optional(v.nullable(hexColour)),
    darkSites: v.optional(v.array(v.string({ min: 1, max: 253 }), { max: 2000 })),
    summonShortcut: v.optional(v.nullable(v.string({ max: 60 }))),
    floatShortcut: v.optional(v.nullable(v.string({ max: 60 }))),
    windowShotShortcut: v.optional(v.nullable(v.string({ max: 60 }))),
    scriptKeys: v.optional(v.array(v.object({ name: v.string({ min: 1, max: 80 }), key: v.string({ min: 1, max: 60 }) }))),
    notesDir: v.optional(v.nullable(v.string({ min: 1, max: 4096 }))),
    externalLinks: v.optional(v.enum(['little', 'tab'])),
    agentSendKey: v.optional(v.enum(['return', 'command-return'])),
    reviewSplit: v.optional(v.boolean()),
    reviewIgnoreSpace: v.optional(v.boolean()),
    lightModel: v.optional(v.boolean()),
    t3: v.optional(v.boolean()),
    orca: v.optional(v.boolean()),
    pageChat: v.optional(v.object({ presetId: v.nullable(v.string({ min: 1, max: 64 })), model: v.nullable(v.string({ min: 1, max: 120 })) })),
    mozelAi: v.optional(v.object({ default: aiChoiceSchema, uses: aiUsesSchema })),
    agentsAwake: v.optional(v.boolean()),
    dictation: v.optional(v.string({ max: 2000 })),
    ownScripts: v.optional(v.array(v.object({ id: v.string({ min: 1, max: 64 }), root: v.string({ min: 1, max: 4096 }), name: v.string({ min: 1, max: 40 }), command: v.string({ min: 1, max: 2000 }), also: v.nullable(v.enum(['worktree', 'settle', 'preview'])) }), { max: 40 })),
    projectEnv: v.optional(v.array(v.object({ root: v.string({ min: 1, max: 4096 }), env: v.array(v.string({ max: 5000 }), { max: 50 }) }), { max: 100 })),
    door: v.optional(v.boolean()),
    t3Browser: v.optional(v.boolean()),
    updates: v.optional(v.object({ auto: v.boolean() })),
    downloadsDir: v.optional(v.nullable(v.string({ min: 1, max: 4096 }))),
    askWhereToSave: v.optional(v.boolean()),
    archiveAfterHours: v.optional(v.number({ min: 0, max: 24 * 365 })),
    clearSettledAfterDays: v.optional(v.number({ int: true, min: 0, max: 365 })),
    worktreeDir: v.optional(v.nullable(v.string({ min: 1, max: 4096 }))),
    notifications: v.optional(v.object({ agentDone: v.optional(v.boolean()), replyBar: v.optional(v.boolean()), agentAsks: v.optional(v.boolean()), agentFailed: v.optional(v.boolean()), sound: v.optional(v.enum([...NOTIFICATION_SOUNDS])) })),
    startup: v.optional(v.enum(['restore', 'fresh'])),
    uiScale: v.optional(v.number({ min: 90, max: 150 })),
    material: v.optional(v.object({ through: v.number({ min: THROUGH_MIN, max: THROUGH_MAX }) })),
    dashboardStyle: v.optional(v.enum([...DASH_STYLES])),
    dashboardName: v.optional(v.string({ max: DASHBOARD_NAME_MAX })),
    blockTrackers: v.optional(v.boolean()),
    autoPip: v.optional(v.boolean()),
    extensionUpdates: v.optional(v.boolean()),
    // Every override at once (a list, since the schema has no maps); the store reads it as data.
    shortcuts: v.optional(v.array(v.object({ id: v.string({ min: 1, max: 40 }), keys: v.array(v.string({ min: 1, max: 60 }), { max: 4 }) }), { max: 200 })),
    terminal: v.optional(
      v.object({
        fontFamily: v.string({ min: 1, max: 200 }),
        fontSize: v.number({ min: 8, max: 32 }),
        palette: v.enum(['muted', 'standard', 'mono']),
        persistSessions: v.boolean(),
        startIn: v.string({ min: 1, max: 4096 }),
      }),
    ),
  }),

  'space:create': v.object({ name: v.optional(v.string({ max: 64 })), private: v.optional(v.boolean()) }),
  'space:activate': v.object({ spaceId: id }),
  'space:rename': v.object({ spaceId: id, name: v.string({ min: 1, max: 64 }), glyph: v.optional(v.nullable(v.string({ max: GLYPH_MAX }))), accent: v.optional(v.nullable(v.enum(['mono', 'blue', 'violet', 'green', 'amber', 'rose']))) }),
  'space:colour': v.object({ spaceId: id, colour: v.nullable(hexColour) }),
  // What a space's disc wears: one of the ready-made icons, a glyph of its own, or neither (its letter). With both, the icon is taken.
  'space:icon': v.object({ spaceId: id, icon: v.nullable(v.enum(SPACE_ICON_IDS)), glyph: v.nullable(v.string({ max: GLYPH_MAX })) }),
  // A project's icon, named by one of its folders of tabs: main finds the project's folder on disk
  // itself. One of the ready-made icons, a glyph of its own, or neither (the cube); a picture only through main's own
  // dialog (`upload`) or a file dropped on the picker, whose path the preload asks Electron for (`drop`: never through
  // `invoke`, so that the page cannot name a path).
  'project-icon:list': v.void(),
  'project-icon:set': v.object({ groupId: id, icon: v.nullable(v.enum(SPACE_ICON_IDS)), glyph: v.nullable(v.string({ max: GLYPH_MAX })) }),
  'project-icon:upload': v.object({ groupId: id }),
  'project-icon:drop': v.object({ groupId: id, path: v.string({ min: 1, max: 4096 }) }),
  // The colour a project's mark (by one of its folders of tabs) or a folder's sign is drawn in: a team
  // hue (`team-0` to `team-7`), a colour of one's own (`#rrggbb`), or none.
  'project-icon:colour': v.object({ groupId: id, colour: v.nullable(markColourValue) }),
  'group:colour': v.object({ groupId: id, colour: v.nullable(markColourValue) }),
  'space:lens': v.object({ spaceId: id, lens: v.nullable(v.object({ kind: v.literal('project'), groupId: id })) }),
  'space:order': v.object({ spaceId: id, order: v.enum(LIST_ORDERS) }),
  // A section of the space's list folded away or back (a press on its rule's sign).
  'space:fold': v.object({ spaceId: id, section: v.enum(SECTION_NAMES), folded: v.boolean() }),
  // The sidebar's menu of new things: a right-click on its room, its list or a rule (that section's own items first), or a
  // press on the + under the list.
  'sidebar:menu': v.object({ x: v.number(), y: v.number(), section: v.nullable(v.enum(SECTION_NAMES)) }),
  // The lens row's broom: the ordinary pages the list shows close (main closes only those that are), and come back.
  'pages:close-ordinary': v.object({ spaceId: id, itemIds: v.array(id, { max: 2000 }) }),
  'pages:bring-back': v.object({ closeId: id }),
  'space:colours': v.object({
    spaceId: id,
    colour: v.optional(v.nullable(hexColour)),
    accent: v.optional(v.nullable(v.enum(['mono', 'blue', 'violet', 'green', 'amber', 'rose']))),
  }),
  // While the Shortcuts page waits for a key, the menu bar must not answer to it.
  'shortcuts:recording': v.object({ on: v.boolean() }),
  'shell:set': v.object({
    sidebar: v.optional(v.enum(['full', 'rail', 'hidden'])),
    sidebarWidth: v.optional(v.number({ int: true, min: SIDEBAR_MIN, max: SIDEBAR_MAX })),
    bookmarksOpen: v.optional(v.boolean()),
    favoritesOpen: v.optional(v.boolean()),
    pageChatWidth: v.optional(v.number({ int: true, min: PAGE_CHAT_WIDTH.min, max: PAGE_CHAT_WIDTH.max })),
    projects: v.optional(v.enum(['full', 'hidden'])),
    projectsWidth: v.optional(v.number({ int: true, min: SIDEBAR_MIN, max: SIDEBAR_MAX })),
    projectFolds: v.optional(v.array(v.enum(SECTION_NAMES), { max: 16 })),
    reviewWidth: v.optional(v.nullable(v.number({ int: true, min: REVIEW_WIDTH.min, max: REVIEW_WIDTH.max }))),
  }),
  'space:remove': v.object({ spaceId: id }),
  // The window's own buttons (macOS): away with the sidebar, back with it.
  'window:buttons': v.object({ visible: v.boolean() }),
  // Where the pointer is now, against the asking window (a sheet that came out with the pointer over a page).
  'shell:pointer': v.void(),

  'item:open-url': v.object({
    input: v.string({ max: 8192 }),
    itemId: v.optional(id),
    background: v.optional(v.boolean()),
  }),
  'item:create': v.object({
    kind: v.enum(['web', 'terminal']),
    // A project's folder: the new tab is that project's (a terminal at its root), whatever the mode.
    groupId: v.optional(id),
    url: v.optional(v.string({ max: 8192 })),
    cwd: v.optional(v.string({ max: 4096 })),
    sessionId: v.optional(id),
    background: v.optional(v.boolean()),
  }),
  'item:activate': v.object({ itemId: id }),
  // A project's tab pressed in the right sidebar: shown in this window's space, whichever space held it.
  'project:show': v.object({ itemId: id }),
  'item:close': v.object({ itemId: id }),
  'item:pin': v.object({ itemId: id, pinned: v.boolean() }),
  // The right sidebar's tiles and pinned rows: a project's folder, a conversation, or a page of a project
  // (`groupId` with `page`) put at `toIndex` of a place (its end when absent; what is there already moves); an entry moved,
  // taken off, opened in the space in front, its menu.
  'pinboard:add': v.object({ place: v.enum(['favorite', 'pinned']), itemId: v.optional(id), groupId: v.optional(id), page: v.optional(v.enum(['home', 'changes', 'automations', 'setup', 'team', 'wiki', 'evals', 'board', 'settings'])), toIndex: v.optional(v.number({ int: true, min: 0, max: 1000 })), hostId: v.optional(v.enum(HOST_IDS)) }),
  'pinboard:move': v.object({ id, place: v.enum(['favorite', 'pinned']), toIndex: v.number({ int: true, min: 0, max: 1000 }) }),
  'pinboard:remove': v.object({ id }),
  'pinboard:open': v.object({ id }),
  'pinboard:context-menu': v.object({ id }),
  'item:move': v.object({ itemId: id, toIndex: v.number({ int: true, min: 0, max: 10000 }) }),
  'item:rename': v.object({ itemId: id, title: v.string({ max: 200 }) }),
  'item:context-menu': v.object({ itemId: id, order: v.optional(orderMenu) }),
  'item:move-to-space': v.object({ itemId: id, spaceId: id }),
  'item:reopen-closed': v.void(),
  'item:mute': v.object({ itemId: id, muted: v.boolean() }),

  // `itemId`: the open tab that is put there, and belongs to the favorite from then on (shared/home.ts).
  'favorite:add': v.object({ url: v.string({ min: 1, max: 8192 }), title: v.optional(v.string({ max: 300 })), itemId: v.optional(id) }),
  'favorite:remove': v.object({ id }),
  'favorite:open': v.object({ id, background: v.optional(v.boolean()) }),
  'favorite:move': v.object({ id, toIndex: v.number({ int: true, min: 0, max: 1000 }) }),
  /** Where a favorite shows: in one space, or in every space (null). */
  'favorite:space': v.object({ id, spaceId: v.nullable(id) }),
  'favorite:context-menu': v.object({ id }),
  'bookmark:add': v.object({ url: v.string({ min: 1, max: 8192 }), title: v.optional(v.string({ max: 300 })), folder: v.optional(v.nullable(v.string({ max: 320 }))), beforeId: v.optional(id), itemId: v.optional(id) }),
  'bookmark:remove': v.object({ id }),
  'bookmark:open': v.object({ id, background: v.optional(v.boolean()) }),
  'bookmark:update': v.object({ id, title: v.optional(v.string({ min: 1, max: 300 })), folder: v.optional(v.nullable(v.string({ max: 320 }))) }),
  'bookmark:move': v.object({ id, toIndex: v.number({ int: true, min: 0, max: 5000 }) }),
  /** A drop in one step: the bookmark into `folder` (null: the top level), before `beforeId` (null: at that folder's end). */
  'bookmark:place': v.object({ id, folder: v.nullable(v.string({ max: 320 })), beforeId: v.nullable(id) }),
  /** A drop of a folder in one step: nested in `into` (null: the top level), before `beforeId` (null: at the end of `into`). */
  'bookmark:folder-place': v.object({ folder: v.string({ min: 1, max: 320 }), into: v.nullable(v.string({ max: 320 })), beforeId: v.nullable(id) }),
  /** A bookmark goes to another space. */
  'bookmark:space': v.object({ id, spaceId: id }),
  /** A bookmark folder of the open space goes to another space with everything in it. */
  'bookmark:folder-space': v.object({ folder: v.string({ min: 1, max: 320 }), spaceId: id }),
  'bookmark:context-menu': v.object({ id, x: v.number(), y: v.number() }),
  'bookmark:folder-toggle': v.object({ folder: v.string({ min: 1, max: 320 }) }),
  'bookmark:folder-menu': v.object({ folder: v.string({ min: 1, max: 320 }), x: v.number(), y: v.number() }),
  'bookmark:folder-rename': v.object({ folder: v.string({ min: 1, max: 320 }), name: v.string({ min: 1, max: 64 }) }),
  /** Nest a folder inside another (null = top level). */
  'bookmark:folder-move': v.object({ folder: v.string({ min: 1, max: 320 }), into: v.nullable(v.string({ max: 320 })) }),
  /** The folder and every bookmark in it (and in the folders inside it) go. */
  'bookmark:folder-remove': v.object({ folder: v.string({ min: 1, max: 320 }) }),
  /** Opens a bookmark folder as a folder of tabs; `move`: its bookmarks leave the library. */
  'bookmark:folder-open': v.object({ folder: v.string({ min: 1, max: 320 }), move: v.optional(v.boolean()) }),
  // `hostId`: the host's section whose head was pressed; absent, Mozel's own section (or a folder of tabs).
  // `ordinary`: a folder with a root drawn on the left (no linked host knows it), offered what any folder is.
  'group:context-menu': v.object({ groupId: id, x: v.number(), y: v.number(), hostId: v.optional(v.enum(HOST_IDS)), ordinary: v.optional(v.boolean()), order: v.optional(orderMenu) }),
  // The right sidebar's order by hand (shared/right-order.ts): every place's list, a place's whole new
  // list (one change), and the menu of a row that has no menu of its own (a bot's, a team's): Move Up and Move Down.
  'right-order:list': v.void(),
  'right-order:set': v.object({ key: v.string({ min: 1, max: ORDER_KEY_MAX }), ids: v.array(v.string({ min: 1, max: ORDER_ID_MAX }), { max: ORDER_IDS_MAX }) }),
  'order:menu': v.object({ x: v.number(), y: v.number(), order: orderMenu }),
  'space:context-menu': v.object({ spaceId: id, x: v.number(), y: v.number() }),
  /** The + of the spaces: New Space and New Private Space. */
  'space:add-menu': v.object({ x: v.number(), y: v.number() }),
  'pane:context-menu': v.object({ itemId: id, pane: v.number({ int: true, min: 0, max: 7 }), x: v.number(), y: v.number() }),
  /** ⌥-click on any chevron: every folder and split of the active space opens or closes. */
  'sidebar:collapse-all': v.object({ collapsed: v.boolean() }),
  /** Pause media in one tab, or in every audible tab when `itemId` is null. */
  'media:pause': v.object({ itemId: v.nullable(id) }),
  /** The strip of what plays: what it shows now; a command for the tab it names. */
  'media:now': v.void(),
  'media:control': v.object({
    itemId: id,
    command: v.union([
      v.object({ kind: v.literal('play') }),
      v.object({ kind: v.literal('pause') }),
      v.object({ kind: v.literal('seek'), by: v.number({ min: -60, max: 60 }) }),
      v.object({ kind: v.literal('volume'), value: v.number({ min: 0, max: 1 }) }),
    ]),
  }),
  /** Save everything (spaces, tabs, splits, folders, bookmarks, favorites, settings) to one JSON file. */
  'data:export': v.void(),
  /** Replace everything from such a file (asks first, then relaunches). */
  'data:import': v.void(),
  /** The site button of a page's bar: what is known about the site, and its three actions, as a menu. */
  'site:menu': v.object({ itemId: id, x: v.number(), y: v.number() }),

  'layout:set': v.object({
    kind: v.enum(['single', 'columns', 'rows', 'triple', 'grid']),
    itemIds: v.optional(v.array(id, { max: 8 })),
    ratio: v.optional(v.number({ min: 0.2, max: 0.8 })),
  }),
  'layout:ratio': v.object({ splitId: v.string({ min: 1, max: 64 }), ratio: v.number({ min: 0, max: 1 }) }),
  'layout:flip': v.object({ splitId: v.string({ min: 1, max: 64 }) }),
  'layout:reset-ratios': v.void(),
  'layout:assign': v.object({ pane: v.number({ int: true, min: 0, max: 7 }), itemId: id }),
  'layout:remove-pane': v.object({ pane: v.number({ int: true, min: 0, max: 7 }) }),
  'layout:swap': v.object({ pane: v.number({ int: true, min: 0, max: 7 }), withPane: v.number({ int: true, min: 0, max: 7 }) }),
  /** A pane moved to an edge of another. */
  'layout:move-pane': v.object({ pane: v.number({ int: true, min: 0, max: 7 }), toPane: v.number({ int: true, min: 0, max: 7 }), zone: v.enum(['left', 'right', 'top', 'bottom']) }),
  'layout:drag': v.object({ active: v.boolean() }),
  /** The stage is about to glide: pictures of its pages; then they are hidden, and shown again. */
  'layout:pictures': v.object({ itemIds: v.optional(v.array(id, { max: MAX_PANES })), peek: v.optional(v.boolean()) }),
  'layout:picture-hide': v.object({ itemIds: v.array(id, { max: MAX_PANES }), hold: v.optional(v.boolean()) }),
  'layout:picture-show': v.void(),
  // Where the sheets of peeking sidebars lie over the stage: none once they have gone, two at most.
  'layout:peek-hold': v.object({ rects: v.array(v.object({ x: position, y: position, width: dimension, height: dimension }), { max: 2 }) }),
  'layout:insert': v.object({
    pane: v.number({ int: true, min: 0, max: 7 }),
    itemId: id,
    zone: v.enum(['left', 'right', 'top', 'bottom', 'auto']),
  }),
  /** Re-tiles the split's panes into equal tiles for their count. */
  'split:tidy': v.object({ splitId: id }),
  /** Arranges the split's panes by a pattern (shared/layout.ts); a `main` pattern gives the pane in front the larger share. */
  'split:arrange': v.object({ splitId: id, pattern: v.enum([...ARRANGE_PATTERNS]) }),
  'layout:divider-menu': v.object({ splitId: v.string({ min: 1, max: 64 }), x: v.number(), y: v.number() }),
  'agent:pick-cwd': v.void(),
  'ext:list': v.void(),
  'ext:pick': v.void(),
  'ext:add': v.object({ path: v.string({ min: 1, max: 4096 }) }),
  'ext:remove': v.object({ path: v.string({ min: 1, max: 4096 }) }),
  'ext:enable': v.object({ path: v.string({ min: 1, max: 4096 }), enabled: v.boolean() }),
  'ext:popup-close': v.void(),
  // An extension of the Chrome Web Store, by its id there: fetched, verified, shown to the user, added on a yes. `itemId`: the tab whose page offered it.
  'ext:store-install': v.object({ id: v.string({ min: 32, max: 32, pattern: /^[a-p]{32}$/ }), itemId: v.optional(id) }),
  'ext:update': v.void(),
  'ext:accept-update': v.object({ path: v.string({ min: 1, max: 4096 }) }),
  'pane:companion': v.object({ itemId: id }),
  'downloads:pick-dir': v.void(),
  'history:clear-range': v.object({ sinceMs: v.number({ min: 0 }) }),
  'space:move': v.object({ spaceId: id, toIndex: v.number({ int: true, min: 0, max: 100 }) }),
  'nav:pip': v.object({ itemId: id }),
  'nav:open-external': v.object({ itemId: id }),
  'archive:list': v.void(),
  'archive:chats': v.void(),
  // The right sidebar's Archived: a project's folder archived (nothing closed), brought back, and what the area holds.
  // Each in one section of the right sidebar: a host's (`hostId`) or Mozel's own (null); `all`, an older mark that holds in every section.
  'project:archive': v.object({ groupId: id, hostId: v.optional(v.nullable(v.enum(HOST_IDS))) }),
  'project:unarchive': v.object({ root: v.string({ min: 1, max: 4096 }), hostId: v.optional(v.nullable(v.enum(HOST_IDS))), all: v.optional(v.boolean()) }),
  'project:delete': v.object({ root: v.string({ min: 1, max: 4096 }), hostId: v.optional(v.nullable(v.enum(HOST_IDS))), all: v.optional(v.boolean()) }),
  'archive:area': v.void(),
  'archive:thread-unarchive': v.object({ threadId: id }),
  'archive:thread-delete': v.object({ threadId: id }),
  'archive:restore': v.object({ id: id }),
  'archive:remove': v.object({ id: v.nullable(id) }),
  // What is selected comes along (a terminal in a window of its own is quoted from there, not from the main window's copy).
  'term:context-menu': v.object({ itemId: id, paneId: v.optional(id), hasSelection: v.boolean(), selection: v.optional(v.string({ max: 200000 })) }),
  // A command asked for in words (shared/term-command.ts): proposed by an agent's lightest model, never run by Mozel.
  'term:suggest': v.object({ itemId: id, words: v.string({ min: 1, max: 2000 }), lines: v.string({ max: 20000 }) }),
  'reader:extract': v.object({ itemId: id }),
  'reader:set': v.object({ itemId: id, on: v.boolean() }),
  'tab:preview': v.object({ itemId: id }),
  'term:bell': v.object({ sessionId: id }),
  'attention:set': v.object({ count: v.number({ int: true, min: 0, max: 999 }) }),
  'nav:history-menu': v.object({ itemId: id, direction: v.enum(['back', 'forward']), x: v.number(), y: v.number() }),
  'term:tail-watch': v.object({ on: v.boolean() }),
  'nav:save-pdf': v.object({ itemId: id }),
  'privacy:clear': v.object({ cookies: v.boolean(), cache: v.boolean(), storage: v.boolean() }),
  'privacy:permissions': v.void(),
  'privacy:reset-scheme': v.object({ scheme: v.string({ min: 1, max: 64 }), origin: v.string({ min: 1, max: 2048 }) }),
  'favorites:import': v.void(),
  /** The browsers found on this Mac (their profiles' files, never started), for Settings' import. */
  'import:browsers': v.void(),
  /** The extensions installed in a browser found on this Mac, by the browser's name as `import:browsers` gave it. */
  'import:extensions': v.object({ browser: v.string({ min: 1, max: 64 }) }),
  /** History from a Chrome-family browser on this Mac (a copy of its SQLite file is read). */
  'history:import': v.void(),
  /** Passwords from a CSV another browser exported (url, username, password columns). */
  'pw:import-csv': v.void(),
  'term:paste-paths': v.object({ sessionId: id, paths: v.string({ max: 100000 }) }),
  'blocker:status': v.void(),
  'group:create': v.object({ itemId: id, name: v.optional(v.string({ max: 64 })) }),
  /** An empty folder in the active space; tabs are dropped in afterwards. */
  'group:create-empty': v.object({ name: v.optional(v.string({ max: 64 })) }),
  /**
   * One sidebar drop, applied atomically: the member (a tab, a split or a folder) lands next to
   * `anchor` (an item id; null = end of the list), joins `groupId` (null = top level), and takes
   * the pinned state of where it landed. A tab leaves its split; a folder cannot nest.
   */
  'list:drop': v.object({
    kind: v.enum(['item', 'split', 'group']),
    id,
    anchor: v.nullable(id),
    after: v.boolean(),
    groupId: v.nullable(id),
    pinned: v.boolean(),
    // The space of the list the drop landed in (the right sidebar draws every space's projects): a tab
    // from another space moves there first. Left out, the member's own space.
    spaceId: v.optional(id),
  }),
  /** The folder's web tabs (and splits) as a bookmark folder of the same name. `move`: what was saved leaves the tab list. */
  'group:bookmark': v.object({ groupId: id, move: v.optional(v.boolean()) }),
  /** The folder as a favorite tile; it stays open and is bound to the tile. */
  'group:favorite': v.object({ groupId: id }),
  'group:move-space': v.object({ groupId: id, spaceId: id }),
  'split:move-space': v.object({ splitId: id, spaceId: id }),
  'split:rename': v.object({ splitId: id, name: v.string({ min: 1, max: 64 }) }),
  'split:toggle': v.object({ splitId: id }),
  'split:activate': v.object({ splitId: id }),
  /** Append an item as a new pane right of the last one. */
  'split:add': v.object({ splitId: id, itemId: id }),
  /** Take an item out of its split (it stays open as a tab). */
  'split:remove-item': v.object({ itemId: id }),
  /** Move the whole split (all its panes) to a list position. */
  'split:move': v.object({ splitId: id, toIndex: v.number({ int: true, min: 0, max: 5000 }) }),
  'split:dissolve': v.object({ splitId: id }),
  'split:close': v.object({ splitId: id }),
  'split:favorite': v.object({ splitId: id }),
  'split:bookmark': v.object({ splitId: id, folder: v.optional(v.nullable(v.string({ max: 320 }))), beforeId: v.optional(id), move: v.optional(v.boolean()) }),
  'split:pin': v.object({ splitId: id, pinned: v.boolean() }),
  /** Move every web pane of the split into a window of its own (and back). */
  'split:popout': v.object({ splitId: id }),
  'split:popin': v.object({ splitId: id }),
  /** ⌃⌘] / ⌃⌘[: the next or previous split of the space. */
  'split:cycle': v.object({ delta: v.enum(['1', '-1']) }),
  'split:context-menu': v.object({ splitId: id, x: v.number(), y: v.number() }),
  'item:popout': v.object({ itemId: id }),
  'item:popin': v.object({ itemId: id }),
  'pw:list': v.void(),
  'pw:for-tab': v.object({ itemId: id }),
  'pw:fill': v.object({ itemId: id, id: v.optional(id) }),
  'pw:save': v.object({ host: v.string({ min: 1, max: 253 }), username: v.string({ max: 200 }), password: v.string({ min: 1, max: 500 }), insecure: v.optional(v.boolean()) }),
  'pw:remove': v.object({ id }),
  'pw:edit': v.object({ id, host: v.string({ min: 1, max: 253 }), username: v.string({ max: 200 }), account: v.string({ max: 200 }) }),
  /** `anchor`: the button that was pressed, by the name the chrome page keeps it under: a question about the copy stands beside it. */
  'pw:copy': v.object({ id, what: v.enum(['username', 'password']), anchor: v.optional(askToken) }),
  'pw:generate': v.void(),
  'pw:menu': v.object({ itemId: id, x: v.number(), y: v.number() }),
  // The Agent button of a page's bar: a native menu, under the button, of what goes to a conversation of
  // the page's space. The page and its conversations are read in main from the item.
  // It opens the send picker under the button (`x`, `y`: the button's lower right corner; `keys`: pressed by a key).
  'page:agent-menu': v.object({ itemId: id, x: v.number(), y: v.number(), keys: v.optional(v.boolean()) }),
  // The marks the window's agents wear (renderer/lib/team-hue.ts), told by the chrome when they change:
  // the send picker, a page of its own, draws each conversation's ball in its lead's mark. Kept per window.
  'agent:tones': v.object({ tones: v.array(v.object({ threadId: id, tone: v.number({ int: true, min: 0, max: 7 }) }), { max: 512 }) }),
  // The send picker for a board: under the button of its pane's bar, its outline to a conversation.
  'board:send-menu': v.object({ itemId: id, x: v.number(), y: v.number(), keys: v.optional(v.boolean()) }),
  // The system's share menu (macOS) for a page's address, read in main from the item: never an address from the renderer.
  'page:share': v.object({ itemId: id, x: v.number(), y: v.number() }),
  /** The hosts the user said Never for (no offer to save a login there), and one taken back. */
  'pw:never': v.void(),
  'pw:never-remove': v.object({ host: v.string({ min: 1, max: 253 }) }),
  'card:list': v.void(),
  /** A card typed into Settings. No security code: there is no field for one. */
  'card:save': v.object({ number: v.string({ min: 12, max: 30 }), name: v.string({ max: 80 }), expMonth: v.number({ int: true, min: 0, max: 12 }), expYear: v.number({ int: true, min: 0, max: 2099 }), nickname: v.optional(v.string({ max: 40 })) }),
  'card:remove': v.object({ id }),
  /** The whole number, shown in Settings after the user proved themselves (`anchor`: the button, as for pw:copy). */
  'card:reveal': v.object({ id, anchor: v.optional(askToken) }),
  // The fill view (main/fill-view.ts): only that view may send these.
  'fill:ready': v.void(),
  'fill:pick': v.object({ id: askToken, index: v.number({ int: true, min: 0, max: 20 }) }),
  'fill:close': v.object({ id: askToken }),
  'fill:manage': v.object({ id: askToken }),
  // The send picker (main/send-picker.ts): only that view may send these, and only what it was offered
  // for the page it was opened for (main checks the conversation and the act against the offer; no page is named here).
  'picker:ready': v.void(),
  // One conversation (`threadId`), or several chosen at once (`threadIds`): the same thing to each.
  'picker:send': v.object({ id: askToken, threadId: v.optional(id), threadIds: v.optional(v.array(id, { max: 20 })), action: v.enum(['address', 'picture', 'point', 'selection', 'element', 'board']) }),
  'picker:start': v.object({ id: askToken }),
  'picker:chat': v.object({ id: askToken, keys: v.optional(v.boolean()) }),
  'picker:rows': v.object({ threadIds: v.array(v.string({ min: 1, max: 200 }), { max: 2000 }) }),
  'picker:close': v.object({ id: askToken }),
  // A page's own conversation (main/page-chat.ts): its panel opened (the conversation made the first
  // time) or closed. The page is read in main from the item; `keys`: asked by a key (the keyboard goes to the panel's field).
  'pagechat:open': v.object({ itemId: id, keys: v.optional(v.boolean()) }),
  'pagechat:close': v.object({ itemId: id }),
  /** Who answers page questions now, in words, for Settings' row (the agent's name, the model's). */
  'pagechat:agent': v.void(),
  // A board's own conversation (main/board-chat.ts): its panel opened (the conversation made the first
  // time) or closed; `keys`: asked by a key (the keyboard goes to the panel's field).
  'boardchat:open': v.object({ itemId: id, keys: v.optional(v.boolean()) }),
  'boardchat:close': v.object({ itemId: id }),
  /** A turn's drawing landed on the board (components/board-ai.ts): remembered with the conversation. */
  'boardchat:drawn': v.object({ itemId: id, turnId: v.string({ min: 1, max: 128 }) }),
  /** `itemId` is an item id or a split id. */
  'group:add': v.object({ itemId: id, groupId: id }),
  /** A tab or a split dropped on a project's tray that has no folder yet in that space: made, then filled. */
  'tray:add': v.object({ itemId: id, root: v.string({ min: 2, max: 4096, pattern: /^\// }), spaceId: id }),
  /** A tray's day folder folded or unfolded: `YYYY-MM-DD`. */
  'tray:fold-day': v.object({ groupId: id, key: v.string({ min: 10, max: 10, pattern: /^\d{4}-\d{2}-\d{2}$/ }), folded: v.boolean() }),
  /** What a project's trays keep: its last `days` days, its newest `items` pages; null: no limit. */
  'tray:keep': v.object({ root: v.string({ min: 2, max: 4096, pattern: /^\// }), days: v.nullable(v.number({ int: true, min: 1, max: TRAY_KEEP_DAYS_MAX })), items: v.nullable(v.number({ int: true, min: 1, max: TRAY_KEEP_ITEMS_MAX })) }),
  'group:remove-item': v.object({ itemId: id }),
  'group:rename': v.object({ groupId: id, name: v.string({ min: 1, max: 64 }) }),
  // `hostId`: a project folded in that host's section only; absent, the folder itself (and every section without a fold of its own).
  'group:toggle': v.object({ groupId: id, hostId: v.optional(v.enum(HOST_IDS)) }),
  'group:ungroup': v.object({ groupId: id }),
  'group:close': v.object({ groupId: id }),
  'blocker:allow': v.object({ host: v.string({ min: 1, max: 253 }), allowed: v.boolean() }),
  'nav:capture': v.object({ itemId: id }),
  // A split holds up to MAX_PANES panes (8): these two take as many, so that the stage's
  // report of every pane (⌘D adds one) is accepted.
  'layout:panes': v.object({
    panes: v.array(v.object({ itemId: id, x: position, y: position, width: dimension, height: dimension }), { max: MAX_PANES }),
  }),
  'term:paste-ack': v.void(),
  // A path ⌘-clicked in a terminal: opened in the app the system has for it, from the session's folder.
  'term:open-path': v.object({ sessionId: id, path: v.string({ min: 1, max: 4096 }) }),
  'term:cwd': v.object({ sessionId: id, cwd: v.string({ max: 4096 }) }),

  'site:info': v.object({ itemId: id }),
  'site:dark': v.object({ host: v.string({ min: 1, max: 253 }), on: v.boolean() }),
  'board:new': v.void(),
  // The page's answer to `boards:keep`: how many boards could not be written.
  'boards:kept': v.object({ left: v.number({ int: true, min: 0, max: 100000 }) }),
  'little:info': v.object({ itemId: id }),
  'little:keep': v.object({ itemId: id }),
  // A conversation in a window of its own (main/conversation-window.ts); what it hands to the main window (its review,
  // its harness, its agent's page), which comes to the front for it.
  'conversation:window': v.object({ itemId: id }),
  // A task's review, and a terminal, in windows of their own. A terminal is moved there, and back.
  'review:window': v.object({ taskId: id }),
  'terminal:window': v.object({ itemId: id }),
  // The folder new terminals start in, chosen in Settings › Terminal.
  'terminal:pick-dir': v.void(),
  'terminal:back': v.object({ itemId: id }),
  'terminal:outside': v.void(),
  // What a review's own window hands to the main window, which comes to the front for it: a tab, a comment for a
  // conversation's field, a new task.
  'review:in-main': v.object({ what: v.enum(['tab', 'comment', 'new-task']), itemId: v.optional(id), text: v.optional(v.string({ max: 20000 })) }),
  // A project's open pull requests by anybody, those asking the user's review first; one reviewed by an agent.
  'project:pulls': v.object({ folder: v.string({ min: 1, max: 4096 }), fresh: v.optional(v.boolean()) }),
  'project:review-pull': v.object({ folder: v.string({ min: 1, max: 4096 }), number: v.number({ int: true, min: 1, max: 100_000_000 }) }),
  // The iOS Simulator beside the conversation (shared/simulator.ts): its devices, a picture of one's screen, one started.
  'simulator:devices': v.void(),
  // A project's evals (shared/evals.ts).
  'evals:cases': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  'evals:list': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  'evals:run': v.object({ folder: v.string({ min: 1, max: 4096 }), presetIds: v.array(v.string({ min: 1, max: 64 }), { max: 4 }), access: v.enum(['supervised', 'accept-edits', 'auto', 'full']) }),
  // What an agent did in the tabs lent to it, recorded (main/recordings.ts).
  'recording:counts': v.object({ threadId: id }),
  'recording:step': v.object({ threadId: id, turnId: id, n: v.number({ int: true, min: 1, max: 1000 }) }),
  'recording:save': v.object({ threadId: id, turnId: id }),
  'simulator:frame': v.object({ udid: v.string({ min: 36, max: 36, pattern: SIM_UDID }) }),
  'simulator:boot': v.object({ udid: v.string({ min: 36, max: 36, pattern: SIM_UDID }) }),
  // A project's wiki (shared/wiki.ts): what is kept, written anew on a press; a file a section names, opened.
  'project:wiki': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  'project:wiki-write': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // A question to a project's wiki, answered by its agent reading only (shared/wiki.ts wikiAskPrompt).
  'project:wiki-ask': v.object({ folder: v.string({ min: 1, max: 4096 }), question: v.string({ min: 1, max: 2000 }) }),
  'project:open-file': v.object({ folder: v.string({ min: 1, max: 4096 }), path: v.string({ min: 1, max: 500 }) }),
  'conversation:in-main': v.object({ itemId: id, what: v.enum(['review', 'turn', 'harness', 'setup']), threadId: v.optional(v.string({ min: 1, max: 64 })), turnId: v.optional(v.nullable(v.string({ min: 1, max: 64 }))) }),
  'little:copy': v.object({ itemId: id }),
  'little:close': v.object({ itemId: id }),
  /** Development and tests: feed a link as if another app had opened it. */
  'external:open': v.object({ url: v.string({ min: 1, max: 8192 }) }),
  /** Register Mozel for http/https (packaged app) and report whether it is the default. */
  'app:default-browser': v.object({ set: v.boolean() }),
  'update:status': v.void(),
  'update:check': v.void(),
  'update:install': v.void(),
  /** Opens the crash log folder in Finder. */
  'app:show-logs': v.void(),
  /** Opens the third-party notices the build carries (THIRD_PARTY_NOTICES.md) in the system's app for it. */
  'app:show-licences': v.void(),
  'app:perf': v.void(),
  /** The chrome page reports its own milestones. */
  'perf:mark': v.object({ name: v.enum(['first-render']) }),
  'notes:pick-dir': v.void(),
  // The boards folder (and older notes) opened in Finder.
  'notes:show': v.void(),
  'site:reset': v.object({ origin: v.string({ max: 2048 }) }),
  'nav:print': v.object({ itemId: id }),
  'nav:zoom': v.object({ itemId: id, action: v.enum(['in', 'out', 'reset']) }),

  'find:start': v.object({
    itemId: id,
    text: v.string({ min: 1, max: 1000 }),
    forward: v.boolean(),
    findNext: v.boolean(),
  }),
  'find:stop': v.object({ itemId: id, action: v.enum(['clearSelection', 'keepSelection', 'activateSelection']) }),

  'history:search': v.object({ query: v.string({ max: 500 }), limit: v.number({ int: true, min: 1, max: 500 }) }),
  'history:remove': v.object({ url: v.string({ max: 8192 }) }),
  'history:clear': v.void(),
  'history:known': v.object({ url: v.string({ max: 8192 }) }),
  'input:keyed': v.void(),

  'palette:query': v.object({ query: v.string({ max: 2000 }), mode: v.enum(['new', 'current']) }),
  'palette:suggest': v.object({ query: v.string({ max: 2000 }) }),
  'palette:run': v.object({
    mode: v.enum(['new', 'current']),
    action: v.union([
      v.object({ kind: v.literal('url'), url: v.string({ max: 8192 }) }),
      v.object({ kind: v.literal('search'), query: v.string({ max: 2000 }) }),
      v.object({ kind: v.literal('copy'), text: v.string({ max: 10000 }) }),
      v.object({ kind: v.literal('item'), itemId: id }),
      v.object({ kind: v.literal('split'), splitId: id }),
      v.object({ kind: v.literal('bookmark'), bookmarkId: id }),
      v.object({ kind: v.literal('favorite'), favoriteId: id }),
      v.object({ kind: v.literal('reopen'), itemId: id }),
      v.object({ kind: v.literal('said'), itemId: id, entry: v.string({ min: 1, max: 200 }), query: v.string({ min: 1, max: 2000 }) }),
      v.object({ kind: v.literal('settled'), threadId: id, entry: v.string({ min: 1, max: 200 }), query: v.string({ min: 1, max: 2000 }) }),
      v.object({ kind: v.literal('t3-said'), threadId: id, query: v.string({ min: 1, max: 2000 }) }),
      v.object({ kind: v.literal('script'), itemId: id, scriptId: id }),
      v.object({ kind: v.literal('ask'), words: v.string({ min: 1, max: 2000 }) }),
      v.object({
        kind: v.literal('command'),
        command: v.enum([
          'tab-close',
          'tab-pin',
          'tab-mute',
          'tab-duplicate',
          'tab-favorite',
          'tab-copy-url',
          'tab-copy-markdown',
          'tab-open-external',
          'tab-pip',
          'tab-reload',
          'tab-reader',
          'tab-chat',
          'tab-mark',
          'tab-pdf',
          'tab-capture',
          'tab-popout',
          'tab-bookmark',
          'tab-fill-password',
          'tab-save-password',
          'generate-password',
          'new-terminal',
          'new-board',
          'new-agent-claude',
          'reply',
          'reply-read',
          'agents',
          'wall',
          'score',
          'tasks',
          'task-review',
          'settle',
          'history',
          'bookmarks',
          'settings',
          'toggle-sidebar',
          'toggle-projects',
          'split-right',
          'lens-project',
          'lens-all',
          'layout-single',
          'layout-columns',
          'layout-rows',
          'layout-triple',
          'layout-grid',
          'layout-tidy',
          'reopen-closed',
          'new-space',
          'new-space-tab',
          'new-private-space',
          'new-window',
          'new-private-window',
          'space-colour',
          'theme-system',
          'theme-light',
          'theme-dark',
          'clear-history',
          'new-quick-chat',
          'new-agent',
          'new-project',
        ]),
      }),
    ]),
  }),
  'palette:close': v.void(),
  /** The palette's box is this tall (its window takes the height: main/overlay.ts). */
  'palette:size': v.object({ height: v.number({ min: 0, max: 4000 }) }),
  'palette:show': v.object({ mode: v.enum(['new', 'current']), query: v.optional(v.string({ max: 2000 })) }),

  'nav:back': v.object({ itemId: id }),
  'nav:forward': v.object({ itemId: id }),
  'nav:reload': v.object({ itemId: id }),
  'nav:stop': v.object({ itemId: id }),

  'layout:bounds': v.object({ x: position, y: position, width: dimension, height: dimension }),
  /** A page that covers the stage (Settings, the Wall) is open: web views hide. Drawers do not come here. */
  // ('setup': the first-run sheet over the window.)
  'layout:panel': v.object({ panel: v.nullable(v.enum(['settings', 'wall', 'tasks', 'dashboard', 'bot', 'setup'])) }),

  // Questions (shared/ask.ts). The chrome page asks one of its own and says where what a
  // question is about stands; the ask page says how large its card came out and what was answered.
  'ask:open': v.object({ question: questionSchema, about: aboutSchema, still: v.boolean() }),
  'ask:located': v.object({ id: askToken, geometry: geometrySchema }),
  'ask:ready': v.void(),
  'ask:measured': v.object({ id: askToken, width: v.number({ min: 0, max: 4096 }), height: v.number({ min: 0, max: 4096 }) }),
  'ask:answer': v.object({ id: askToken, action: askToken, remember: v.boolean(), byKey: v.boolean() }),


  'download:show': v.object({ id }),
  'download:cancel': v.object({ id }),

  'term:attach': v.object({ sessionId: id }),
  'term:detach': v.object({ sessionId: id }),
  'term:write': v.object({ sessionId: id, data: v.string({ max: 65536 }) }),
  // Whether the shell holds the terminal now (a click on its line moves the cursor only then), and inside tmux the pane's state.
  'term:edit-state': v.object({ sessionId: id }),
  // ⌘↑ / ⌘↓ inside tmux: the prompt before or after, in tmux's copy mode. `prompts`: the text of prompts seen in this
  // terminal, searched for when the shell marks none (OSC 133).
  'term:prompt-jump': v.object({ sessionId: id, back: v.boolean(), prompts: v.array(v.string({ max: 400 }), { max: 40 }) }),
  'term:reply': v.object({ sessionId: id, text: v.string({ max: 8192 }), ai: v.boolean() }),
  'term:resize': v.object({
    sessionId: id,
    cols: v.number({ int: true, min: 2, max: 1000 }),
    rows: v.number({ int: true, min: 1, max: 1000 }),
  }),
  'term:kill': v.object({ sessionId: id }),
  // The rows of a session's tmux pane, what has scrolled away included: the terminal in the window holds only its screen.
  'term:history': v.object({ sessionId: id, rows: v.number({ int: true, min: 1, max: 2000 }) }),
  // The sessions this window shows (on its stage, not under a page that covers it): a command's end there is not told.
  'term:in-view': v.object({ sessionIds: v.array(id, { max: 256 }) }),
  // A terminal tab's own panes: split off a pane (the one with the keyboard when none is named),
  // closed (asked first while a program runs in it), given the keyboard, a divider dragged.
  'term:split': v.object({ itemId: id, paneId: v.optional(id), side: v.enum(['right', 'down']) }),
  'term:pane-close': v.object({ itemId: id, paneId: id }),
  'term:pane-focus': v.object({ itemId: id, paneId: id }),
  'term:pane-ratio': v.object({ itemId: id, splitId: v.string({ min: 1, max: 64 }), ratio: v.number({ min: 0, max: 1 }) }),
  // The shells of a terminal tab shown one at a time: a shell added in the folder of the one shown,
  // the way they are shown (one at a time, side by side, stacked), one moved along the strip, the strip's menu, and the
  // name a pane's program gives its own shell (a pane does not rename its tab).
  'term:new-shell': v.object({ itemId: id }),
  'term:shells-view': v.object({ itemId: id, view: v.enum(['one', 'row', 'column']) }),
  'term:shell-move': v.object({ itemId: id, paneId: id, index: v.number({ int: true, min: 0, max: 7 }) }),
  'term:shells-menu': v.object({ itemId: id, paneId: v.optional(id) }),
  'term:pane-title': v.object({ sessionId: id, title: v.string({ min: 1, max: 200 }) }),
  /** Is tmux installed (for the persistent-sessions switch)? */
  'term:tmux': v.void(),
  /** Changed files in the git repository that holds `cwd` (read-only). */
  'git:status': v.object({ cwd: v.string({ min: 1, max: 4096 }) }),
  'git:diff': v.object({ cwd: v.string({ min: 1, max: 4096 }), path: v.string({ min: 1, max: 4096 }), untracked: v.boolean() }),
  'term:list': v.void(),

  'agent:create': v.object({
    presetId: v.string({ min: 1, max: 64 }),
    command: v.optional(v.string({ min: 1, max: 1000 })), // only used with presetId 'custom'
    cwd: v.optional(v.string({ max: 4096 })),
    title: v.optional(v.string({ max: 100 })),
    open: v.optional(v.boolean()),
  }),
  'agent:rename': v.object({ sessionId: id, title: v.string({ min: 1, max: 100 }) }),
  'agent:presets': v.void(),

  // Tasks: work given to an agent (shared/tasks.ts). A task is named by its
  // id only; folders are given when one is made, never afterwards.
  'task:list': v.void(),
  // What a new task would be for: the folder (the one named, or the open project's), its repository, the agents there are.
  'task:context': v.object({ cwd: v.optional(v.string({ min: 1, max: 4096 })) }),
  // A task for no project: a new, empty folder of its own is made for it and named.
  'task:scratch': v.void(),
  'task:create': v.object({
    prompt: v.string({ max: 20_000 }),
    presetId: v.string({ min: 1, max: 64 }),
    cwd: v.string({ min: 1, max: 4096 }),
    isolation: v.enum(['worktree', 'local']),
    // On top of another task (a stack).
    onTop: v.optional(v.string({ min: 1, max: 64 })),
    // The branch it starts from, when not the one the project is on (local, or origin/…).
    from: v.optional(v.string({ min: 1, max: 200 })),
    // Given the same words as other tasks, each by another agent: the race they are compared in.
    race: v.optional(v.string({ min: 8, max: 64, pattern: /^[A-Za-z0-9-]+$/ })),
    // The thread's title, where the caller names one (a test, a rule): T3 does not regenerate it then.
    title: v.optional(v.string({ min: 1, max: 200 })),
    // For an agent with a conversation of Mozel's own: what it may do, whether it plans first, its model and effort.
    start: v.optional(
      v.object({
        access: v.optional(v.enum(['supervised', 'accept-edits', 'auto', 'full'])),
        plan: v.optional(v.boolean()),
        model: v.optional(v.nullable(v.string({ min: 1, max: 200 }))),
        effort: v.optional(v.nullable(v.string({ min: 1, max: 64 }))),
        // Its tab is made behind what is in front: the user goes on where they are.
        behind: v.optional(v.boolean()),
        // It begins at this time (epoch ms): the task is made now and its first message is held until then.
        after: v.optional(v.number({ min: 0, max: 8_640_000_000_000_000 })),
        // Its agent runs in a terminal, with the program's own screen, also where Mozel could draw the conversation.
        terminal: v.optional(v.boolean()),
      }),
    ),
    // Pictures for its first message (a window taken by the system-wide key): never kept with the task.
    images: v.optional(v.array(v.object({ mediaType: v.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: v.string({ max: 7_200_000 }) }), { max: 8 })),
    // The agent chosen on the desk's chip: a host, its provider instance, a model and an effort from its catalog.
    agent: v.optional(aiChoiceSchema),
    // The host whose project it is for: it begins there, never in another host's project of the same folder.
    host: v.optional(v.enum(HOST_IDS)),
    // The issue it is started from (shared/task-issue.ts checks it again).
    issue: v.optional(v.object({ name: v.string({ min: 2, max: 21 }), title: v.string({ max: 2000 }), url: v.string({ min: 9, max: 2000 }) })),
  }),
  'task:changes': v.object({ taskId: id, fresh: v.optional(v.boolean()) }),
  'task:restack': v.object({ taskId: id }),
  // The branch the task came from brought into its own; a conflict goes to the task's agent.
  'task:bring-base': v.object({ taskId: id }),
  'task:diff': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }), untracked: v.boolean(), ignoreSpace: v.optional(v.boolean()), sinceHead: v.optional(v.boolean()) }),
  'task:commits': v.object({ taskId: id }),
  'task:commit-diff': v.object({ taskId: id, sha: v.string({ min: 40, max: 64 }), path: v.string({ min: 1, max: 4096 }), ignoreSpace: v.optional(v.boolean()) }),
  'task:search': v.object({ taskId: id, query: v.string({ min: 1, max: 200 }) }),
  'task:viewed': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }), hash: v.nullable(v.string({ min: 4, max: 64 })) }),
  'task:commit': v.object({ taskId: id, message: v.string({ max: 5000 }), files: v.optional(v.array(v.string({ min: 1, max: 4096 }), { max: 2000 })), partial: v.optional(v.array(v.object({ path: v.string({ min: 1, max: 4096 }), leave: v.array(v.string({ min: 3, max: 2000 }), { max: 500 }) }), { max: 200 })) }),
  // One file of the task put back as it was when the task began.
  'task:take-back-file': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }) }),
  'task:take-back-hunk': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }), hunk: v.string({ min: 3, max: 2000 }) }),
  'task:merge': v.object({ taskId: id }),
  'task:push': v.object({ taskId: id }),
  // A task's pull request, through the host's own program on the user's machine (main/pull-request.ts).
  // `ask`: the host is asked where it stands (a press). Without it only what is known here is told: whether the program is there, and what was last heard.
  'task:pr': v.object({ taskId: id, ask: v.boolean() }),
  'task:pr-create': v.object({ taskId: id, title: v.string({ min: 1, max: 300 }), body: v.string({ max: 60_000 }), draft: v.boolean() }),
  'task:pr-ready': v.object({ taskId: id }),
  // Where the button that asked stands (for the menu of other ways of merging, when the host allows them).
  'task:pr-land': v.object({ taskId: id, x: v.number(), y: v.number() }),
  // The failing checks, or what the review said (its comments on lines asked of the host now), handed to the task's agent.
  'task:pr-hand': v.object({ taskId: id, what: v.enum(['checks', 'review']) }),
  // A review of the pull request submitted through the host of the conversation (T3 Code's `pullRequests.submitReview`), and the
  // thread's worktree removed by that host on the user's press (docs/decisions/0015-engine-to-t3.md B1, B3); the removal asks first.
  'task:pr-review': v.object({ taskId: id, verdict: v.enum(['approve', 'request-changes', 'comment']), body: v.string({ max: 60_000 }) }),
  'task:worktree-remove': v.object({ taskId: id }),
  // A conversation's heartbeats (shared/schedules.ts; made by `agent:every`): the list, one less, and one sent now whatever the clock says.
  'schedule:list': v.void(),
  'schedule:remove': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'schedule:run': v.object({ id: v.string({ min: 1, max: 64 }) }),
  // Dictation (shared/voice.ts): the user began one (the microphone may be used until it ends), it ended or was let go,
  // and the sound that was recorded, to be written down by the program the user named.
  'voice:begin': v.void(),
  'voice:end': v.void(),
  'voice:write': v.object({ wav: v.string({ min: 60, max: WAV_MAX_BASE64 }) }),
  // Settled conversations (shared/agent.ts `settled`): the tab of one that is done leaves the list, the conversation is
  // kept; brought back, it is a tab again in its project's folder. The list of a project's settled ones is a menu.
  'agent:settle': v.object({ itemId: id }),
  'agent:unsettle': v.object({ threadId: id, groupId: v.optional(id) }),
  'group:settled-menu': v.object({ groupId: id, x: v.number(), y: v.number() }),
  // Marks on a page (shared/page-element.ts): the pointer on or away for a page, a mark's sign taken out or pointed
  // at beside the field, and the message that goes (which takes the picture of the page with it).
  'marks:state': v.void(),
  'marks:toggle': v.object({ itemId: id }),
  'marks:drop': v.object({ threadId: id, n: v.number({ min: 1, max: 99 }) }),
  'marks:deepen': v.object({ threadId: id, n: v.nullable(v.number({ min: 1, max: 99 })) }),
  'marks:take': v.object({ threadId: id }),
  // A marked element changed in place (shared/page-element.ts, design): what it shows now; a property or its words changed.
  'marks:look': v.object({ threadId: id, n: v.number({ min: 1, max: 99 }) }),
  'marks:design': v.object({ threadId: id, n: v.number({ min: 1, max: 99 }), prop: v.optional(v.enum([...DESIGN_PROPS])), value: v.optional(v.string({ max: 80 })), text: v.optional(v.nullable(v.string({ max: 300 }))) }),
  // The projects open in Mozel (a folder of a project in a space that is not private): what a script of one's own is kept for.
  'project:list': v.void(),
  // A conversation's nest in its project's folder, opened or folded by a press.
  'item:nest': v.object({ itemId: id, open: v.boolean() }),
  'project:page': v.object({ groupId: id, page: v.enum(['home', 'changes', 'automations', 'setup', 'team', 'wiki', 'evals', 'board', 'settings']), threadId: v.optional(v.nullable(id)) }),
  // What a project's conversations did today, counted; and, on a press, what an agent suggests doing next (shared/digest.ts).
  'project:digest': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // A repository cloned into a folder chosen for it; a folder made a repository (shared/repos.ts).
  'project:clone': v.object({ url: v.string({ min: 1, max: 2000 }), parent: v.string({ min: 1, max: 4096 }) }),
  'project:start-repo': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // A new project from a name, in a folder chosen for it: made a repository with a first commit (shared/repos.ts).
  'project:create': v.object({ name: v.string({ min: 1, max: 200 }), parent: v.string({ min: 1, max: 4096 }) }),
  // New Project: a folder for it from main's own dialog (and whether it is a repository), then the
  // project made: an existing folder (`folder`) or a new one by name in a folder (`name`, `parent`), a repository made when
  // `git` is asked, added to the hosts chosen. The + of a host's Agents: New Agent or New Project….
  'project:pick-folder': v.object({ purpose: v.enum(['folder', 'parent']) }),
  'project:new': v.object({ folder: v.optional(v.string({ min: 1, max: 4096 })), name: v.optional(v.string({ min: 1, max: 200 })), parent: v.optional(v.string({ min: 1, max: 4096 })), git: v.boolean(), hostIds: v.array(v.enum(HOST_IDS), { max: 4 }) }),
  'host:plus-menu': v.object({ x: v.number(), y: v.number() }),
  // Whether a project is a repository with an origin; publishing one without (shared/repos.ts).
  'project:origin': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  'project:publish': v.object({ folder: v.string({ min: 1, max: 4096 }), name: v.string({ min: 1, max: 100 }), visibility: v.enum(['private', 'public']) }),
  // A lead's team (shared/team.ts): its record and where it stands; its agents may talk to each other or not; the user
  // says something in its chat (to some of them, none named: all); the user lets paused agents go on.
  'team:log': v.object({ lead: id }),
  'team:talk': v.object({ lead: id, on: v.boolean() }),
  'team:post': v.object({ lead: id, to: v.array(id, { max: 32 }), text: v.string({ min: 1, max: 20_000 }) }),
  'team:resume': v.object({ lead: id }),
  'project:suggest': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // The door (shared/door.ts): what the page may know of it.
  'door:state': v.void(),
  // Mozel's browser tools for T3 Code's agents (decision 0015 D2): the bridge's state, its lines for an agent's settings
  // put on the clipboard, or written there on the user's press (after a question that shows the change).
  'bridge:state': v.void(),
  'bridge:copy': v.object({ to: v.enum(['claude', 'codex']) }),
  'bridge:write': v.object({ to: v.enum(['claude', 'codex']) }),
  'review:state': v.object({ taskId: id }),
  'agent:add-account': v.object({ presetId: v.string({ min: 1, max: 64 }), name: v.string({ min: 1, max: 30 }) }),
  'agent:account-login': v.object({ presetId: v.string({ min: 1, max: 64 }) }),
  'agent:account-status': v.object({ presetId: v.string({ min: 1, max: 64 }) }),
  'review:run': v.object({ taskId: id, presetId: v.string({ min: 1, max: 64 }) }),
  'review:fix': v.object({ taskId: id, ids: v.nullable(v.array(v.string({ min: 1, max: 16 }), { max: 30 })) }),
  'review:copy': v.object({ taskId: id, ids: v.nullable(v.array(v.string({ min: 1, max: 16 }), { max: 30 })) }),
  'review:mark': v.object({ taskId: id, ids: v.array(v.string({ min: 1, max: 16 }), { max: 30 }), state: v.enum(['open', 'dismissed']) }),
  'task:archive': v.object({ taskId: id }),
  'task:keep-from-race': v.object({ taskId: id }),
  'draft:list': v.void(),
  'draft:add': v.object({ prompt: v.string({ min: 1, max: 20_000 }), presetId: v.string({ min: 1, max: 64 }), folder: v.string({ min: 1, max: 4096 }), why: v.optional(v.string({ min: 1, max: 120 })) }),
  'draft:remove': v.object({ id: v.string({ min: 8, max: 64 }) }),
  // Quick tasks (shared/quick-tasks.ts): a kept task started by a press; a project's auto turned on or off; the projects on auto.
  'quick:start': v.object({ id: v.string({ min: 8, max: 64 }) }),
  // A quick chat as an empty tab on the left: made, then begun by its first message.
  'quick:new': v.void(),
  'quick:begin': v.object({ itemId: id, words: v.string({ min: 1, max: 20000 }) }),
  'task:labels': v.object({ taskId: id, labels: v.array(v.string({ min: 1, max: 24 }), { max: 5 }) }),
  // Where a task stands on its project's board, set by the user (null: where its state puts it).
  'task:stage': v.object({ taskId: id, stage: v.nullable(v.enum(['todo', 'doing', 'review', 'done'])) }),
  'task:hand-to-folder': v.object({ taskId: id }),
  'task:take-from-folder': v.object({ taskId: id }),
  'task:bring-from-folder': v.object({ taskId: id }),
  'task:restart': v.object({ taskId: id }),
  // A quick chat (a task without a project) made a project of the name, in the folder chosen.
  'task:promote': v.object({ taskId: id, name: v.string({ min: 1, max: 200 }), parent: v.string({ min: 1, max: 4096 }) }),
  'task:to-worktree': v.object({ taskId: id }),
  'task:rename': v.object({ taskId: id, title: v.string({ min: 1, max: 200 }) }),

  // A board's file (shared/board.ts), whole: read when its tab is drawn, written at every change of the board.
  'board:read': v.object({ itemId: id }),
  'board:write': v.object({ itemId: id, text: v.string({ max: 2_097_152 }) }),

  // Conversations with agents (main/agent/engine.ts). A thread is named by its id; the page that
  // shows one asks for it whole once (`agent:view`) and is told what happens after (`agent:event`).
  'agent:list': v.void(),
  // The link to T3 Code (docs/decisions/0014-t3-code.md): its state, a pairing link pasted once, forgetting it, T3 itself.
  't3:state': v.void(),
  't3:pair': v.object({ link: v.string({ min: 1, max: 4096 }) }),
  't3:forget': v.void(),
  't3:retry': v.void(),
  't3:open': v.void(),
  // A secret an agent asked for through T3: the values typed
  // on its card by field key, or null for Decline. Its own channel, so that no other call's handler, log or record ever
  // holds a value; main answers only a secret card that waits in that conversation, and forgets the values with the call.
  't3:secret-answer': v.object({
    threadId: id,
    requestId: v.string({ min: 1, max: 64 }),
    values: v.nullable(v.array(v.object({ key: v.string({ max: 200 }), value: v.string({ min: 1, max: 10_000 }) }), { max: 20 })),
  }),
  // Every host of conversations (shared/agent-hosts.ts): the cards Settings › Agents draws one block
  // from each, and the same presses by the host's id. The `t3:*` calls above are T3's through the same registry.
  'hosts:state': v.void(),
  'hosts:enable': v.object({ hostId: v.enum(HOST_IDS), on: v.boolean() }),
  'hosts:pair': v.object({ hostId: v.enum(HOST_IDS), link: v.string({ min: 1, max: 4096 }) }),
  // One press, nothing pasted, where the host offers it on this Mac (T3 Code's own `t3` command).
  'hosts:pair-quick': v.object({ hostId: v.enum(HOST_IDS) }),
  'hosts:forget': v.object({ hostId: v.enum(HOST_IDS) }),
  'hosts:retry': v.object({ hostId: v.enum(HOST_IDS) }),
  'hosts:open': v.object({ hostId: v.enum(HOST_IDS) }),
  // What each host offers Mozel's own AI (shared/mozel-ai.ts): the providers ready now, with their models, for Settings' lists.
  'hosts:catalog': v.void(),
  // T3's snooze presets for now (its menu's), and T3's row actions the conversation's More menu offers.
  't3:snooze-times': v.void(),
  't3:thread': v.object({ itemId: id, action: v.enum(['archive', 'delete', 'mark-unread', 'auto-settle-on', 'auto-settle-off', 'copy-path', 'copy-branch', 'copy-id', 'make-project']) }),
  'agent:view': v.object({ threadId: id }),
  // The other agents a conversation can be handed to (presets Mozel draws the conversation of), and the hand-over itself.
  'agent:others': v.object({ threadId: id }),
  // The other providers the host lets the conversation move to, with their models, or why it cannot.
  'agent:providers': v.object({ threadId: id }),
  'agent:hand-over': v.object({ threadId: id, presetId: v.string({ min: 1, max: 64 }) }),
  // Another agent's opinion of a conversation: a branch beside it, handed to that agent, asked to read and change nothing.
  'agent:second-opinion': v.object({ threadId: id, presetId: v.string({ min: 1, max: 64 }) }),
  // Workflows an agent asked for: the list, and the user's run, no and stop.
  'workflow:list': v.void(),
  'workflow:run': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'workflow:decline': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'workflow:stop': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'workflow:close': v.object({ id: v.string({ min: 1, max: 64 }) }),
  // A task's review guide: where it stands, and a press that writes it (again).
  'guide:state': v.object({ taskId: v.string({ min: 1, max: 64 }) }),
  'guide:write': v.object({ taskId: v.string({ min: 1, max: 64 }) }),
  // The commit message and the pull request's words, written by the task's agent from its changes (asked on a press).
  'task:words': v.object({ taskId: v.string({ min: 1, max: 64 }) }),
  'task:name': v.object({ taskId: id }),
  // The branches a task may start from, and a pull request's branch fetched to start from (both on a press).
  'task:branches': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // The desk's shelf of projects: whether each is a repository, and the branch it is on.
  'task:shelf': v.object({ roots: v.array(v.string({ min: 1, max: 4096 }), { max: 12 }) }),
  'task:fetch-branch': v.object({ folder: v.string({ min: 1, max: 4096 }), branch: v.string({ min: 1, max: 200 }) }),
  // The keys of the hosts spoken to with one (Bitbucket, GitCafe, Linear): whether each is kept, one kept, one forgotten. The key never comes back.
  'host-key:state': v.void(),
  // `vault`: the key is where it is in that password manager (a reference, no secret), read when it is first needed.
  'host-key:save': v.object({ host: v.enum(['bitbucket', 'gitcafe', 'linear', 'jira']), key: v.string({ min: 1, max: 2000 }), email: v.optional(v.nullable(v.string({ max: 254 }))), site: v.optional(v.nullable(v.string({ max: 300 }))), vault: v.optional(v.enum(['op', 'pass', 'dl', 'lpass', 'keychain'])) }),
  'host-key:forget': v.object({ host: v.enum(['bitbucket', 'gitcafe', 'linear', 'jira']) }),
  // The field over any app: brought up (its key, a test), and sent away (Escape, its task started).
  'agent:models': v.void(),
  'agent:resident': v.object({ threadId: id, soul: v.nullable(v.string({ max: 4000 })) }),
  'float:show': v.void(),
  'float:hide': v.void(),
  // What the system-wide key for the window in front does (main/app.ts takeFrontWindow).
  'float:shot': v.void(),
  // A tab lent to a conversation's agent: the menu of what can be lent (at the button), and taking one back.
  'agent:lend-menu': v.object({ threadId: id, x: v.number(), y: v.number() }),
  // A folder it may work in besides its own: chosen in a dialog (add), or taken back.
  'agent:add-dir': v.object({ threadId: id }),
  'agent:sandbox': v.object({ threadId: id, on: v.boolean() }),
  'agent:remove-dir': v.object({ threadId: id, dir: v.string({ min: 1, max: 4096 }) }),
  // A lent terminal's own menu, from the chip on its row: hand it back to the agent, or take it back.
  'terminal:lent-menu': v.object({ sessionId: id, x: v.number(), y: v.number() }),
  'agent:take-back': v.object({ threadId: id, itemId: id }),
  // The page's bar while an agent drives it: Take Over (the agent waits, the page is the user's) or Hand Back.
  'agent:take-over': v.object({ itemId: id, on: v.boolean() }),
  // Keep Sign-ins for a conversation's lent tabs: on, or off (asked first); and which conversations keep them.
  'agent:keep-sign-ins': v.object({ threadId: id, on: v.boolean() }),
  'agent:kept-sign-ins': v.void(),
  // A Mermaid diagram of an answer, drawn apart from this page (main/diagrams.ts): its words, the page's colours, dark or light.
  'diagram:draw': v.object({
    code: v.string({ min: 1, max: 50_000 }),
    dark: v.boolean(),
    vars: diagramVars,
  }),
  // The plans' usage, as the agents' own programs reported it (one per program).
  'agent:usage': v.void(),
  // The meter's detail was opened (`press`: pressed): the conversation's program is asked for the usage again, at most so often.
  'agent:usage-ask': v.object({ threadId: id, press: v.boolean() }),
  /** The plan's limits of the provider a conversation runs on, as its host reads them. */
  'agent:limits': v.object({ threadId: id }),
  // A secret an agent asks for: the open requests of a conversation, and the user's answer (the value, or null to decline).
  'agent:secret-asks': v.object({ threadId: id }),
  'agent:secret-answer': v.object({ threadId: id, id: v.string({ min: 1, max: 64 }), value: v.nullable(v.string({ min: 1, max: 10_000 })) }),
  // A secret's card answered with a 1Password reference (read with the user's own op), and whether op is there.
  // A secret's card answered from a password manager: which one, where the value is (and the Keychain's account or KeePassXC's database), and a password the manager is given once (KeePassXC's, Bitwarden's when locked).
  'agent:secret-from': v.object({
    threadId: id,
    id: v.string({ min: 1, max: 64 }),
    vault: v.optional(v.enum(['op', 'bw', 'pass', 'dl', 'kp', 'lpass', 'keychain'])),
    reference: v.string({ min: 1, max: 500 }),
    extra: v.optional(v.nullable(v.string({ max: 1024 }))),
    password: v.optional(v.nullable(v.string({ max: 1024 }))),
  }),
  'secret:providers': v.void(),
  // A heartbeat: these words into this conversation every so often (minutes apart), as a schedule (shared/schedules.ts).
  'agent:every': v.object({ threadId: id, every: v.number({ int: true, min: 5, max: 7 * 24 * 60 }), prompt: v.string({ min: 1, max: 20_000 }) }),
  // What an agent left running (a server, a watcher), and the Stop of one of them.
  'agent:behind': v.object({ threadId: id }),
  'agent:behind-stop': v.object({ threadId: id, pid: v.number({ int: true, min: 2, max: 2 ** 31 }) }),
  // The end of what one of them prints, where its agent says where that goes (null where it does not).
  'agent:behind-output': v.object({ threadId: id, pid: v.number({ int: true, min: 2, max: 2 ** 31 }) }),
  // One of the agent's other settings (an AgentOption): the engine takes only a value the agent offers.
  'agent:option': v.object({ threadId: id, option: v.string({ min: 1, max: 200 }), value: v.union([v.string({ min: 1, max: 200 }), v.boolean()]) }),
  // A picture an answer names by a path of its conversation's folder, read as a data: address (or null).
  'agent:picture': v.object({ threadId: id, path: v.string({ min: 1, max: 4096 }) }),
  // The pictures of a drop that gave the page no file (a promise of one: a screenshot's thumbnail), from the drag pasteboard.
  'agent:drag-picture': v.void(),
  // A page an agent made (an HTML file of its conversation's folder), opened as a tab with no network.
  'agent:open-page': v.object({ threadId: id, path: v.string({ min: 1, max: 4096 }) }),
  /** A page an agent showed through its host (T3's html_render), by its id there: opened beside as a page with no network. */
  'agent:open-frame': v.object({ threadId: id, id: v.string({ min: 1, max: 128 }) }),
  /** The same page drawn in the conversation: its address, framed by the chrome page alone. */
  'agent:frame-address': v.object({ threadId: id, id: v.string({ min: 1, max: 128 }) }),
  // A turn cut off when Mozel closed: the agent is told so, and goes on.
  'agent:go-on': v.object({ threadId: id }),
  // Mozel's own goal of a conversation (`/goal`): set with words, or paused, resumed, cleared.
  'agent:goal': v.object({ threadId: id, text: v.optional(v.string({ min: 1, max: 2000 })), what: v.optional(v.enum(['pause', 'resume', 'clear'])) }),
  'agent:send': v.object({
    threadId: id,
    text: v.string({ max: 400_000 }),
    // Pictures as base64: five megabytes each at most (checked again where they are kept).
    images: v.optional(v.array(v.object({ mediaType: v.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: v.string({ max: 7_200_000 }) }), { max: 8 })),
    steer: v.optional(v.boolean()),
    // Held until this time (epoch ms): a message that waits for a usage limit to end. The engine caps how far ahead.
    after: v.optional(v.number({ min: 0, max: 8_640_000_000_000_000 })),
    // This message begins a fresh session of the agent's (`/clear` armed it; T3 Code's `freshContext`).
    fresh: v.optional(v.boolean()),
  }),
  'agent:interrupt': v.object({ threadId: id }),
  'agent:answer': v.object({
    threadId: id,
    requestId: v.string({ min: 1, max: 200 }),
    choice: v.optional(v.enum(['allow', 'allow-session', 'deny'])),
    // How far an allow reaches, from the card's slider (shared/approval-reach.ts); main takes only a stop the request offered.
    reach: v.optional(v.enum(['once', 'conversation', 'project', 'everywhere'])),
    // The agent's own option the press stood for (ACP); main takes it only when it was offered with the request.
    option: v.optional(v.string({ min: 1, max: 200 })),
    text: v.optional(v.string({ max: 20_000 })),
    answers: v.optional(v.array(v.object({ question: v.string({ max: 64 }), labels: v.array(v.string({ max: 2000 }), { max: 20 }) }), { max: 20 })),
    access: v.optional(v.enum(['supervised', 'accept-edits', 'auto', 'full'])),
    // Attached to a question's answer: pictures of the field, and the copies main made of files the user picked.
    pictures: v.optional(v.array(v.object({ mediaType: v.string({ max: 40 }), data: v.string({ max: 14_000_000 }) }), { max: 10 })),
    files: v.optional(v.array(v.string({ min: 1, max: 4096 }), { max: 10 })),
    // A host's card: the name a proposed bot is made under, the parts of an import left out (their indices).
    name: v.optional(v.string({ min: 1, max: 64 })),
    leaveOut: v.optional(v.array(v.number({ int: true, min: 0, max: 100 }), { max: 40 })),
  }),
  // Files picked to go with a question's answer: copied into the conversation's own folder; their names and copies.
  'agent:answer-pick': v.object({ threadId: id }),
  'agent:configure': v.object({
    threadId: id,
    model: v.optional(v.nullable(v.string({ min: 1, max: 200 }))),
    effort: v.optional(v.nullable(v.string({ min: 1, max: 64 }))),
    access: v.optional(v.enum(['supervised', 'accept-edits', 'auto', 'full'])),
    plan: v.optional(v.boolean()),
    // One of the agent's own modes (the engine takes only one the agent has named).
    mode: v.optional(v.string({ min: 1, max: 200 })),
    // The host's provider the model is of (T3's provider instance: another one moves the conversation there).
    instance: v.optional(v.string({ min: 1, max: 200 })),
  }),
  // A model the user named for a preset is taken out of its list again.
  'agent:model-forget': v.object({ presetId: v.string({ min: 1, max: 64 }), model: v.string({ min: 1, max: 200 }) }),
  'agent:queue-edit': v.object({ threadId: id, id, text: v.nullable(v.string({ max: 400_000 })) }),
  'agent:queue-send': v.object({ threadId: id, id }),
  'agent:rewind': v.object({ threadId: id, turnId: id, files: v.boolean() }),
  // The score of a project (components/score.ts): its conversations as lines through time, in the order asked for.
  'score:lines': v.object({ threadIds: v.array(id, { max: 60 }) }),
  // The commits of the score's conversations, beside it (shared/score.ts commitOwner).
  'score:commits': v.object({ threadIds: v.array(id, { max: 60 }) }),
  // The team's threads beside a conversation (shared/commit-threads.ts), and one commit of them opened under its row.
  'threads:commits': v.object({ threadId: id }),
  'threads:commit': v.object({ threadId: id, sha: v.string({ pattern: /^[0-9a-f]{40,64}$/ }) }),
  // What a conversation was before it went back comes back, as a conversation of its own beside it.
  'score:bring-back': v.object({ asideId: id }),
  // What a conversation was before each time it went back, for its own menu: when, until when it is kept, how many turns.
  'agent:asides': v.object({ threadId: id }),
  // A branch: a new conversation, as a tab, that knows what was said before a turn; and a new session in the same one.
  // `turnId` null: off the end, with everything said so far. `text`: its first message. `beside`: shown next to the one it came from.
  'agent:fork': v.object({ threadId: id, turnId: v.nullable(id), text: v.optional(v.string({ max: 400_000 })), beside: v.optional(v.boolean()) }),
  'agent:fresh': v.object({ threadId: id }),
  // The agent's program starts again with its next message, the conversation kept: it reads its files anew.
  'agent:restart': v.object({ threadId: id }),
  // A leave given beyond once is taken back from its receipt in the conversation (shared/approval-reach.ts).
  'agent:leave-undo': v.object({ threadId: id, leaveId: id }),
  // The same from Agent setup's list of what was allowed from conversations (Forget).
  'approvals:forget': v.object({ leaveId: id }),
  // The harness as layers (shared/harness.ts): what the agent is given, and a change asked for in words.
  'harness:get': v.object({ threadId: id }),
  // `newFile`: a recommended part to add, a new file inside the harness's own paths (checked in main) offered to the edit.
  'harness:propose': v.object({ threadId: id, words: v.string({ min: 1, max: HARNESS_WORDS_MAX }), newFile: v.optional(v.string({ min: 1, max: 300 })) }),
  'harness:apply': v.object({ threadId: id, proposalId: id }),
  'harness:drop': v.object({ proposalId: id }),
  'harness:audit': v.object({ threadId: id }),
  // What the project's conversations with this agent did with its harness (Agent setup, stage ②): Mozel's own record.
  'harness:use': v.object({ threadId: id }),
  // The commits that touched the harness's files in the project (Agent setup, stage ③), read from git.
  'harness:history': v.object({ threadId: id }),
  // A recommended setup (stage ④): the conversation's agent asked once, read-only, on the user's press.
  'harness:recommend': v.object({ threadId: id }),
  'agent:turn-files': v.object({ threadId: id, turnId: id }),
  'agent:turn-diff': v.object({ threadId: id, turnId: id, path: v.string({ min: 1, max: 4096 }) }),
  'agent:draft': v.object({ threadId: id, text: v.string({ max: 400_000 }) }),
  // Put to sleep until a time (epoch ms), or woken (null).
  'agent:snooze': v.object({ threadId: id, until: v.nullable(v.number({ min: 0, max: 8_640_000_000_000_000 })) }),
  'agent:stash': v.object({ threadId: id, text: v.string({ max: 400_000 }) }),
  // The composer's stash (shared/stash.ts): the list, words put aside, one restored (it leaves the list), one dropped.
  'stash:list': v.void(),
  'stash:add': v.object({ threadId: id, text: v.string({ min: 1, max: 400_000 }) }),
  'stash:take': v.object({ id }),
  'stash:drop': v.object({ id }),
  'agent:seen': v.object({ threadId: id }),
  'agent:image': v.object({ threadId: id, name: v.string({ min: 1, max: 140 }) }),
  // Another app's window for the field (decision 0010): the windows there are, and one of them taken as a picture.
  'agent:windows': v.void(),
  // macOS keeps something from Mozel that a page of its own needed: a card says where to allow it.
  'system:refused': v.object({ kind: v.union([v.literal('microphone'), v.literal('camera'), v.literal('screen')]) }),
  'agent:window-shot': v.object({ threadId: id, id: v.string({ min: 1, max: 200 }) }),
  'agent:catalog': v.object({ presetId: v.string({ min: 1, max: 64 }) }),
  // Whether a preset's program is there to be started (on the PATH of the user's shell).
  'agent:installed': v.object({ presetId: v.string({ min: 1, max: 64 }) }),
  // The pull requests of the repository a conversation works in, for its `#` (asked of the host's program when `#` is typed).
  'agent:pulls': v.object({ threadId: id }),
  // The pull requests of the repository a folder is in, for the home's "From a pull request…" (asked when pressed).
  'task:pulls': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // A task's pull request's review threads: read on a press; written by the user's gh after a question.
  'task:pull-threads': v.object({ taskId: id }),
  'task:pull-comment': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }), line: v.number({ int: true, min: 1, max: 10_000_000 }), startLine: v.nullable(v.number({ int: true, min: 1, max: 10_000_000 })), side: v.enum(['LEFT', 'RIGHT']), body: v.string({ min: 1, max: 20_000 }) }),
  'task:pull-reply': v.object({ taskId: id, commentId: v.number({ int: true, min: 1, max: Number.MAX_SAFE_INTEGER }), body: v.string({ min: 1, max: 20_000 }) }),
  'task:pull-resolve': v.object({ taskId: id, threadId: v.string({ min: 9, max: 125, pattern: THREAD_ID }), resolved: v.boolean() }),
  // Its open issues, for the home's "From an issue or PR…" (asked when pressed).
  'task:issues': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // The agents Mozel knows by name (shared/agent.ts `KNOWN_AGENTS`): whether each one's program is on this machine, and the preset that starts it, if there is one.
  'agent:known': v.void(),
  // A preset is made for an agent Mozel knows by name, whose program is on this machine and has none yet.
  'agent:adopt': v.object({ id: v.string({ min: 1, max: 32 }) }),
  'agent:find-files': v.object({ threadId: id, query: v.string({ max: 300 }) }),
  // A file the agent named, opened in the app the system has for it (Mozel has no editor of its own);
  // a terminal in the conversation's folder, as a tab beside it.
  'agent:open-file': v.object({ threadId: id, path: v.string({ min: 1, max: 4096 }), line: v.optional(v.number({ int: true, min: 1, max: 10_000_000 })) }),
  'task:open-file': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }) }),
  'agent:open-terminal': v.object({ threadId: id }),
  'agent:paste-to-terminal': v.object({ threadId: id, text: v.string({ min: 1, max: 100_000 }), run: v.optional(v.boolean()) }),
  // What the conversation's commands serve on this machine, opened beside it: the one address, or a menu of them.
  'agent:open-served': v.object({ threadId: id }),
  'agent:export': v.object({ threadId: id, format: v.enum(['markdown', 'json']) }),
  // A part of a conversation saved as a file of the user's: the save dialog in main, then a toast's Show in Finder.
  'chat:save': v.object({ threadId: id, what: chatSaveWhat }),
  'chat:reveal': v.object({ id }),
  'agent:open-in': v.object({ threadId: id }),
  'agent:compact': v.object({ threadId: id }),
  'agent:cli-sessions': v.void(),
  'agent:cli-folders': v.void(),
  'agent:plan-doc': v.object({ threadId: id, requestId: v.string({ min: 1, max: 200 }) }),
  'agent:plan-build': v.object({ threadId: id, requestId: v.string({ min: 1, max: 200 }), access: v.optional(v.enum(['supervised', 'accept-edits', 'auto', 'full'])) }),
  'agent:plan-model': v.object({ threadId: id, model: v.nullable(v.string({ min: 1, max: 200 })) }),
  'inbox:list': v.void(),
  'inbox:open': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'inbox:read-all': v.void(),
  'inbox:clear': v.void(),
  'notify:try': v.void(),
  // The first-run sheet (shared/first-run.ts): whether this window shows it now (main writes that it was shown before
  // it answers), that it was closed, what was found on this Mac, and an import from a browser it found (by the
  // browser's name main gave, never a path; Settings' import uses it too).
  'setup:begin': v.void(),
  'setup:end': v.object({ started: v.boolean() }),
  'setup:look': v.void(),
  'setup:import': v.object({ browser: v.string({ min: 1, max: 64 }), what: v.enum(['bookmarks', 'history']) }),
  // Claude Code's plugins and the skills (shared/plugins.ts), as its own program lists them: for the harness's place.
  'plugins:list': v.object({ project: v.nullable(v.string({ min: 1, max: 4096 })) }),
  // A project's skills and MCP servers in each provider's own files (main/skills-mcp.ts): read, a change shown, written, undone.
  'kit:view': v.object({ groupId: id }),
  'kit:plan': v.object({
    groupId: id,
    change: v.union([
      v.object({ kind: v.literal('add-mcp'), from: v.object({ agent: v.enum(KIT_AGENT_IDS), name: v.string({ min: 1, max: 64 }) }), to: v.array(v.enum(KIT_AGENT_IDS), { max: 4 }) }),
      v.object({ kind: v.literal('remove-mcp'), agents: v.array(v.enum(KIT_AGENT_IDS), { max: 4 }), name: v.string({ min: 1, max: 64 }) }),
      v.object({ kind: v.literal('add-skill'), from: v.string({ min: 1, max: 4096 }), to: v.array(v.enum(['.claude/skills', '.agents/skills']), { max: 2 }) }),
      v.object({ kind: v.literal('remove-skill'), dir: v.enum(['.claude/skills', '.agents/skills']), name: v.string({ min: 1, max: 100 }) }),
    ]),
  }),
  'kit:apply': v.object({ planId: v.string({ min: 36, max: 36 }) }),
  'kit:undo': v.object({ undoId: v.string({ min: 36, max: 36 }) }),
  // A past session, to the host chosen on the desk (null: the first that can take one in).
  'agent:cli-import': v.object({ program: v.enum(['claude', 'codex']), id: v.string({ min: 36, max: 36 }), hostId: v.nullable(v.enum(HOST_IDS)) }),
  'agent:cli-import-to': v.object({ hostId: v.nullable(v.enum(HOST_IDS)) }),
  'agent:token-limit': v.object({ threadId: id, tokens: v.nullable(v.number({ int: true, min: 1_000, max: 1_000_000_000 })) }),
  'agent:helper-stop': v.object({ threadId: id, callId: v.string({ min: 1, max: 200 }) }),
  'agent:shell': v.object({ threadId: id, command: v.string({ min: 1, max: 4000 }) }),
  'agent:sent': v.void(),
  'agent:preview': v.object({ threadId: id }),
  'agent:preview-stop': v.object({ threadId: id }),
  'agent:previews': v.void(),
  // The dashboard: the one board, kept by main; each window says whether it shows it.
  'dashboard:get': v.void(),
  'dashboard:visible': v.object({ on: v.boolean() }),
  // The Dashboard row's menu (Rename…), at the pointer.
  'dashboard:context-menu': v.object({ x: v.number(), y: v.number() }),
  // The grid: every part at one of the five sizes and at its cell on a grid of `columns`
  // (shared/dash-grid.ts), checked again in main (inside the grid, no two on one cell).
  'dashboard:arrange': v.object({ columns: v.number({ int: true, min: 1, max: 12 }), parts: v.array(v.object({ id: widgetPart, size: v.enum(['S', 'M', 'L', 'W', 'XL']), col: v.number({ int: true, min: 0, max: 11 }), row: v.number({ int: true, min: 0, max: 399 }) }), { max: 61 }) }),
  // A board with no places yet placed as the window draws it: its order packed at this window's columns, once.
  'dashboard:place': v.object({ columns: v.number({ int: true, min: 1, max: 12 }) }),
  // A widget of the user's own words: a Note or Links (shared/widget-make.ts), at a place in the order or the end.
  'dashboard:create': v.object({ kind: v.enum(['note', 'links']), title: v.string({ max: 60 }), size: v.enum(['S', 'M', 'L', 'W', 'XL']), text: v.optional(v.string({ max: 4_000 })), links: v.optional(v.array(v.object({ title: v.string({ min: 1, max: 80 }), url: v.string({ min: 9, max: 2048, pattern: /^https:\/\// }) }), { max: 12 })), at: v.optional(dashCell) }),
  // A widget's Edit place: its title, a Note's words, Links' addresses.
  'dashboard:configure': v.object({ id: widgetId, title: v.optional(v.string({ min: 1, max: 60 })), text: v.optional(v.string({ max: 4_000 })), links: v.optional(v.array(v.object({ title: v.string({ min: 1, max: 80 }), url: v.string({ min: 9, max: 2048, pattern: /^https:\/\// }) }), { max: 12 })) }),
  // New Widget…: the user's words, a size and a kind, made by the AI the user chose for dashboard widgets, through its host.
  // New Widget…: the AI's widget as a preview first (`propose`), then put on the board (`adopt`) or dropped.
  'dashboard:propose': v.object({ words: v.string({ min: 3, max: 600 }), size: v.enum(['S', 'M', 'L', 'W', 'XL']), template: v.enum(['any', 'figure', 'meter', 'ranking', 'trend', 'list']) }),
  'dashboard:adopt': v.object({ id: widgetId, at: v.optional(dashCell) }),
  'dashboard:discard': v.object({ id: widgetId }),
  'dashboard:lock': v.object({ on: v.boolean() }),
  'dashboard:restore': v.object({ id: widgetId }),
  'dashboard:refresh': v.object({ id: widgetId }),
  'dashboard:set-refresh': v.object({ id: widgetId, every: v.enum(['live', '1m', '5m', '15m', '1h', '6h', '1d', 'manual']) }),
  'dashboard:set-projects': v.object({ id: widgetId, mode: v.enum(['all', 'current', 'chosen']), chosen: v.array(v.string({ pattern: /^p-[a-z0-9]{6,24}$/ }), { max: 20 }) }),
  'dashboard:remove': v.object({ id: widgetId }),
  'dashboard:add': v.object({ id: widgetId, at: v.optional(dashCell) }),
  'dashboard:approve': v.object({ key: v.string({ min: 3, max: 1100 }) }),
  'dashboard:activity': v.void(),
  // The to-do and calendar widgets: each a press of the user's. A row is named by the key the widget
  // was shown (main checks that it shows it still); lists and calendars by their ids.
  'dashboard:todo-done': v.object({ id: widgetId, key: agendaKey, done: v.boolean() }),
  'dashboard:todo-add': v.object({ id: widgetId, title: v.string({ min: 1, max: 300 }), due: v.nullable(v.string({ pattern: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/ })), list: v.optional(v.nullable(v.string({ min: 1, max: 255, pattern: /^[A-Za-z0-9][A-Za-z0-9:._@+/=-]{0,254}$/ }))) }),
  // (A to-do renamed or given another day, opened in Reminders; what a widget shows.)
  'dashboard:todo-rename': v.object({ id: widgetId, key: agendaKey, title: v.string({ min: 1, max: 300 }) }),
  'dashboard:todo-due': v.object({ id: widgetId, key: agendaKey, due: v.nullable(v.string({ pattern: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/ })) }),
  'dashboard:todo-open': v.object({ id: widgetId, key: agendaKey }),
  'dashboard:set-show': v.object({ id: widgetId, show: v.enum(['today', 'week', 'all', 'auto', 'agenda', 'day']) }),
  'dashboard:row-delete': v.object({ id: widgetId, key: agendaKey }),
  'dashboard:event-add': v.object({ id: widgetId, title: v.string({ min: 1, max: 300 }), day: v.string({ pattern: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/ }), time: v.nullable(v.string({ pattern: /^([01]\d|2[0-3]):[0-5]\d$/ })) }),
  'dashboard:event-open': v.object({ id: widgetId, key: agendaKey }),
  'dashboard:request-access': v.object({ id: widgetId }),
  'dashboard:open-privacy': v.object({ id: widgetId }),
  'dashboard:set-lists': v.object({ id: widgetId, chosen: v.array(v.string({ min: 1, max: 255, pattern: /^[A-Za-z0-9][A-Za-z0-9:._@+/=-]{0,254}$/ }), { max: 40 }) }),
  // The gallery: a dashboard preset in place of the board (the board before kept as d-last), the
  // board or a widget kept as the user's own, a catalogue widget added (a ticker with the user's symbols, source and pace),
  // Mozel's preset hidden or the user's own deleted, and put back; a ticker's symbols and source.
  'dashboard:apply': v.object({ id: presetId }),
  'dashboard:save-board': v.object({ name: v.string({ max: 40 }) }),
  'dashboard:save-widget': v.object({ id: widgetId, name: v.optional(v.string({ max: 40 })) }),
  'dashboard:add-entry': v.object({ entry: presetId, at: v.optional(dashCell), size: v.optional(v.enum(['S', 'M', 'L', 'W', 'XL'])), title: v.optional(v.string({ min: 1, max: 60 })), symbols: v.optional(symbols), every: v.optional(v.enum(['live', '1m', '5m', '15m', '1h', '6h', '1d', 'manual'])) }),
  'dashboard:gallery-remove': v.object({ id: presetId }),
  'dashboard:gallery-restore': v.object({ id: presetId }),
  'dashboard:gallery-show-hidden': v.void(),
  'dashboard:set-quotes': v.object({ id: widgetId, symbols: v.optional(symbols) }),
  'dashboard:set-period': v.object({ id: widgetId, period: v.enum(['1W', '1M', '3M', '1Y', '5Y', 'MAX']) }),
  // Orca's bots (shared/orca-bots-ipc.ts).
  ...orcaBotsInvokeSchemas,
} as const satisfies Record<string, Schema<unknown>>;

export type InvokeChannel = keyof typeof invokeSchemas;
export type InvokeRequest<K extends InvokeChannel> = Infer<(typeof invokeSchemas)[K]>;

export interface InvokeResponses extends OrcaBotsInvokeResponses {
  'dashboard:get': DashboardView;
  'dashboard:visible': void;
  'dashboard:context-menu': void;
  'dashboard:arrange': void;
  'dashboard:create': { id: string };
  'dashboard:configure': void;
  'dashboard:place': void;
  'dashboard:propose': WidgetProposal;
  'dashboard:adopt': { id: string };
  'dashboard:discard': void;
  'dashboard:lock': void;
  'dashboard:restore': void;
  'dashboard:refresh': void;
  'dashboard:set-refresh': void;
  'dashboard:set-projects': void;
  'dashboard:remove': void;
  'dashboard:add': void;
  'dashboard:approve': void;
  'dashboard:activity': ActivityEntry[];
  'dashboard:todo-done': void;
  'dashboard:todo-add': void;
  'dashboard:todo-rename': void;
  'dashboard:todo-due': void;
  'dashboard:todo-open': void;
  'dashboard:set-show': void;
  'dashboard:row-delete': void;
  'dashboard:event-add': void;
  'dashboard:event-open': void;
  'dashboard:request-access': void;
  'dashboard:open-privacy': void;
  'dashboard:set-lists': void;
  'dashboard:apply': { name: string };
  'dashboard:save-board': { id: string };
  'dashboard:save-widget': { id: string };
  'dashboard:add-entry': { id: string };
  'dashboard:gallery-remove': void;
  'dashboard:gallery-restore': void;
  'dashboard:gallery-show-hidden': void;
  'dashboard:set-quotes': void;
  'dashboard:set-period': void;
  'state:get': AppStateSnapshot;
  'app:info': AppInfo;
  'settings:get': Settings;
  'settings:set': Settings;

  'space:create': { spaceId: string };
  'space:activate': void;
  'space:rename': void;
  'space:colour': void;
  'space:icon': void;
  'project-icon:list': ProjectIcons;
  'project-icon:set': void;
  'project-icon:upload': PictureOutcome;
  'project-icon:drop': PictureOutcome;
  'project-icon:colour': void;
  'group:colour': void;
  'space:lens': void;
  'space:order': void;
  'space:fold': void;
  'sidebar:menu': void;
  'pages:close-ordinary': { closeId: string | null; count: number };
  'pages:bring-back': { count: number };
  'space:colours': void;
  'shortcuts:recording': void;
  'shell:set': void;
  'space:remove': void;
  'window:buttons': void;
  /** Window points from the content's top left (past its edges too); `screenEdge`: which of its sides are the display's own. */
  'shell:pointer': { x: number; y: number; width: number; height: number; screenEdge: { left: boolean; right: boolean } } | null;

  'item:open-url': { itemId: string };
  'item:create': { itemId: string };
  'item:activate': void;
  'project:show': void;
  'item:close': void;
  'item:pin': void;
  'pinboard:add': { id: string };
  'pinboard:move': void;
  'pinboard:remove': void;
  'pinboard:open': void;
  'pinboard:context-menu': void;
  'item:move': void;
  'item:rename': void;
  'item:context-menu': void;
  'item:move-to-space': void;
  'item:reopen-closed': { itemId: string | null };
  'item:mute': void;

  'favorite:add': { id: string };
  'favorite:remove': void;
  'favorite:open': { itemId: string };
  'favorite:move': void;
  'favorite:space': void;
  'favorite:context-menu': void;
  'bookmark:add': { id: string };
  'bookmark:remove': void;
  'bookmark:open': { itemId: string | null };
  'bookmark:update': void;
  'bookmark:move': void;
  'bookmark:place': void;
  'bookmark:folder-place': void;
  'bookmark:space': void;
  'bookmark:folder-space': void;
  'bookmark:context-menu': void;
  'bookmark:folder-toggle': void;
  'bookmark:folder-menu': void;
  'bookmark:folder-rename': void;
  'bookmark:folder-move': void;
  'bookmark:folder-remove': void;
  'bookmark:folder-open': { groupId: string | null };
  'group:context-menu': void;
  'right-order:list': RightOrder;
  'right-order:set': void;
  'order:menu': void;
  'space:context-menu': void;
  'space:add-menu': void;
  'pane:context-menu': void;
  'sidebar:collapse-all': void;
  'media:pause': { paused: number };
  'media:now': NowPlaying | null;
  'media:control': { done: boolean };
  'data:export': { path: string | null };
  'data:import': { path: string | null };
  'site:menu': void;

  'layout:set': void;
  'layout:ratio': void;
  'layout:flip': void;
  'layout:reset-ratios': void;
  'layout:divider-menu': void;
  'layout:assign': void;
  'layout:remove-pane': void;
  'layout:swap': void;
  'layout:move-pane': void;
  'layout:drag': void;
  'layout:pictures': { pictures: Array<{ itemId: string; image: string; width: number; height: number; anchor: 'left' | 'center'; left: string; right: string }> };
  'layout:picture-hide': void;
  'layout:picture-show': void;
  'layout:peek-hold': void;
  'layout:insert': void;
  'split:tidy': void;
  'split:arrange': void;
  'agent:pick-cwd': { path: string | null };
  'ext:list': ExtensionSummary[];
  'ext:pick': { summary: ExtensionSummary | null };
  'ext:add': void;
  'ext:remove': void;
  'ext:enable': void;
  'ext:popup-close': void;
  'ext:store-install': { added: boolean };
  'ext:update': { updated: number };
  'ext:accept-update': void;
  'pane:companion': { itemId: string };
  'downloads:pick-dir': { path: string | null };
  'history:clear-range': void;
  'space:move': void;
  'nav:pip': { ok: boolean };
  'nav:open-external': void;
  'archive:list': ArchivedTab[];
  'archive:chats': ArchivedChat[];
  'project:archive': void;
  'project:unarchive': void;
  'project:delete': void;
  'archive:area': ArchiveArea;
  'archive:thread-unarchive': void;
  'archive:thread-delete': void;
  'archive:restore': { itemId: string };
  'archive:remove': void;
  'term:context-menu': void;
  'term:suggest': { command: string; says: string; by: string };
  'reader:extract': ReaderArticle | null;
  'reader:set': void;
  'tab:preview': TabPreview;
  'term:bell': void;
  'attention:set': void;
  'nav:history-menu': void;
  'term:tail-watch': void;
  'nav:save-pdf': { path: string | null };
  'privacy:clear': void;
  'privacy:permissions': { origins: PermissionDecision[]; schemes: ExternalDecision[] };
  'privacy:reset-scheme': void;
  'favorites:import': (BookmarkImportResult & { browser: string }) | null;
  'import:browsers': FoundBrowser[];
  'import:extensions': { browser: string; extensions: BrowserExtension[] };
  'history:import': { imported: number; browser: string } | null;
  'pw:import-csv': { imported: number; skipped: number } | null;
  'term:paste-paths': void;
  'blocker:status': BlockerStatus;
  'group:create': { groupId: string };
  'group:create-empty': { groupId: string };
  'list:drop': void;
  'group:bookmark': { saved: number; kept: number };
  'group:favorite': void;
  'group:move-space': void;
  'split:move-space': void;
  'split:rename': void;
  'split:toggle': void;
  'split:activate': void;
  'split:add': void;
  'split:remove-item': void;
  'split:move': void;
  'split:dissolve': void;
  'split:close': void;
  'split:favorite': void;
  'split:bookmark': void;
  'split:pin': void;
  'split:popout': void;
  'split:popin': void;
  'split:cycle': void;
  'split:context-menu': void;
  'item:popout': void;
  'item:popin': void;
  'pw:list': { available: boolean; entries: PasswordEntry[] };
  'pw:for-tab': PasswordEntry[];
  'pw:fill': { ok: boolean };
  'pw:save': PasswordEntry;
  'pw:remove': void;
  'pw:edit': PasswordEntry;
  'pw:copy': void;
  'pw:generate': { password: string };
  'pw:menu': void;
  'page:agent-menu': void;
  'agent:tones': void;
  'board:send-menu': void;
  /** The address the share menu was opened for; null where there is nothing to share (no page, no web address, not macOS). */
  'page:share': { shared: string | null };
  'pw:never': { hosts: string[] };
  'pw:never-remove': void;
  'card:list': { available: boolean; cards: CardEntry[] };
  'card:save': CardEntry;
  'card:remove': void;
  'card:reveal': { number: string } | null;
  'fill:ready': void;
  'fill:pick': void;
  'fill:close': void;
  'fill:manage': void;
  'picker:ready': void;
  'picker:send': void;
  'picker:start': void;
  'picker:chat': void;
  'picker:rows': void;
  'picker:close': void;
  'pagechat:open': { threadId: string };
  'pagechat:close': void;
  'boardchat:open': { threadId: string };
  'boardchat:close': void;
  'boardchat:drawn': void;
  'pagechat:agent': { presetId: string; agent: string; model: string | null; modelName: string } | null;
  'group:add': void;
  'tray:add': void;
  'tray:fold-day': void;
  /** How many pages went to History › Archived. */
  'tray:keep': { moved: number };
  'group:remove-item': void;
  'group:rename': void;
  'group:toggle': void;
  'group:ungroup': void;
  'group:close': void;
  'blocker:allow': void;
  'nav:capture': { path: string | null };
  'layout:panes': void;
  'term:paste-ack': void;
  'term:open-path': void;
  'term:cwd': void;

  'site:info': SiteInfo;
  'site:dark': void;
  'board:new': { itemId: string };
  'boards:kept': void;
  'little:info': { title: string; url: string; host: string };
  'little:keep': void;
  'conversation:window': void;
  'review:window': void;
  'terminal:window': void;
  'terminal:pick-dir': { path: string | null };
  'terminal:back': void;
  'terminal:outside': string[];
  'review:in-main': void;
  'project:pulls': { list: InboxLine[]; message: string };
  'project:review-pull': { taskId: string };
  'simulator:devices': { ok: true; list: SimDevice[] } | { ok: false; message: string };
  'evals:cases': { cases: EvalCase[] | null; problem: string; agents: Array<{ id: string; name: string }>; runner: { hostId: AgentHostId | null; why: string } };
  'evals:list': EvalRun[];
  'evals:run': EvalRun;
  'recording:counts': Record<string, number>;
  'recording:step': { data: string; words: string; at: number } | null;
  'recording:save': { path: string | null };
  'simulator:frame': { mediaType: 'image/png' | 'image/jpeg'; data: string };
  'simulator:boot': void;
  'project:wiki': { wiki: Wiki | null; since: number | null; writing: boolean };
  'project:wiki-write': Wiki;
  'project:open-file': void;
  'project:wiki-ask': { answer: string; files: string[]; by: string; at: number };
  'conversation:in-main': void;
  'little:copy': void;
  'little:close': void;
  'external:open': void;
  'app:default-browser': { isDefault: boolean; packaged: boolean };
  'update:status': UpdateStatus;
  'update:check': void;
  'update:install': void;
  'app:show-logs': void;
  'app:show-licences': void;
  'app:perf': PerfReport;
  'perf:mark': void;
  'notes:pick-dir': { path: string | null };
  'notes:show': void;
  'site:reset': void;
  'nav:print': void;
  'nav:zoom': void;

  'find:start': void;
  'find:stop': void;

  'history:search': HistoryEntry[];
  'history:remove': void;
  'history:clear': void;
  /** What Mozel knows of an address before its page has answered (the title it had, the site's icon). */
  'history:known': { title: string; icon: string | null };
  /** Whether the last input in the sender's window was a key (any page of it, the palette included): no motion then. */
  'input:keyed': boolean;

  'palette:query': PaletteAnswer;
  'palette:suggest': { query: string; suggestions: string[] };
  'palette:run': void;
  'palette:close': void;
  'palette:size': void;
  'palette:show': void;

  'nav:back': void;
  'nav:forward': void;
  'nav:reload': void;
  'nav:stop': void;

  'layout:bounds': void;
  'layout:panel': void;

  'ask:open': Answer | null;
  'ask:located': void;
  'ask:ready': void;
  'ask:measured': void;
  'ask:answer': void;

  'download:show': void;
  'download:cancel': void;

  'term:attach': { scrollback: string; info: PtySessionInfo };
  'term:detach': void;
  'term:write': void;
  'term:edit-state': { prompt: boolean | null; pane: TmuxPaneState | null };
  'term:prompt-jump': { moved: boolean };
  'term:reply': void;
  'term:resize': void;
  'term:in-view': void;
  'term:split': { paneId: string | null };
  'term:pane-close': { closed: boolean };
  'term:pane-focus': void;
  'term:pane-ratio': void;
  'term:new-shell': { paneId: string | null };
  'term:shells-view': void;
  'term:shell-move': void;
  'term:shells-menu': void;
  'term:pane-title': void;
  'term:kill': void;
  /** Null for a session outside tmux. */
  'term:history': { rows: string[]; cols: number; wrapped: boolean[] } | null;
  'term:tmux': { available: boolean; path: string | null };
  /** `unfiltered`: filters of the repository's own configuration that were not run (main/git.ts). */
  'git:status': { root: string | null; files: Array<{ path: string; status: string; untracked: boolean }>; unfiltered: string[] };
  'git:diff': { diff: string };
  'term:list': PtySessionInfo[];

  'agent:create': { sessionId: string; itemId: string | null };
  'agent:rename': void;
  'agent:presets': AgentPreset[];

  'task:list': Task[];
  'task:context': TaskContext;
  'task:scratch': { folder: string };
  'task:create': { taskId: string; note?: string };
  'task:changes': TaskChanges | null;
  'task:diff': { diff: string };
  'task:commits': TaskCommit[];
  'task:commit-diff': { diff: string };
  'task:search': { hits: DiffHit[]; more: boolean };
  'task:viewed': void;
  'task:commit': { ok: boolean; message: string };
  'task:take-back-file': { ok: boolean; message: string };
  'task:take-back-hunk': { ok: boolean; message: string };
  'task:merge': { ok: boolean; message: string };
  'task:restack': { ok: boolean; message: string };
  'task:bring-base': { ok: boolean; message: string };
  'task:push': { ok: boolean; message: string; url: string | null };
  'task:pr': TaskPullRequest;
  'task:pr-create': TaskPullRequest;
  'task:pr-ready': TaskPullRequest;
  'task:pr-land': TaskPullRequest;
  'task:pr-hand': void;
  'task:pr-review': TaskPullRequest;
  'task:worktree-remove': { ok: boolean; message: string };
  'schedule:list': ScheduleView[];
  'schedule:remove': void;
  'schedule:run': void;
  'voice:begin': { ok: boolean; message: string };
  'voice:end': void;
  'voice:write': { text: string };
  'agent:settle': { ok: boolean };
  'agent:unsettle': void;
  'group:settled-menu': void;
  'marks:state': MarksView | null;
  'marks:toggle': void;
  'marks:drop': void;
  'marks:deepen': void;
  'marks:take': { picture: string | null };
  'marks:look': DesignLook | null;
  'marks:design': { value: string } | null;
  'project:list': Array<{ name: string; folder: string }>;
  'item:nest': void;
  'project:page': { itemId: string | null };
  /** `asks`: the agent a suggestion would be asked of; null when the user has none. */
  'project:digest': { digest: ProjectDigest; asks: string | null };
  'project:clone': { folder: string };
  'project:create': { folder: string };
  'project:pick-folder': { path: string | null; repository: boolean };
  'project:new': { root: string; groupId: string | null; added: AgentHostId[]; failed: Array<{ hostId: AgentHostId; says: string }> };
  'host:plus-menu': 'agent' | 'project' | null;
  'project:start-repo': void;
  'project:origin': { repository: boolean; origin: boolean };
  'project:publish': { url: string };
  /** `members`: the lead first, then its children with a conversation; `talk`: whether they may talk to each other. */
  'team:log': { notes: TeamNote[]; members: string[]; talk: boolean; thisHour: number; budget: number; paused: boolean };
  'team:talk': void;
  'team:post': { sent: number };
  'team:resume': void;
  'project:suggest': { by: string; tasks: Suggestion[] };
  'door:state': DoorView;
  'bridge:state': BridgeState;
  'bridge:copy': void;
  'bridge:write': BridgeState;
  'review:state': FindingsState;
  'agent:add-account': { presetId: string };
  'agent:account-login': void;
  'agent:account-status': { signedIn: boolean | null };
  'review:run': void;
  'review:fix': void;
  'review:copy': void;
  'review:mark': void;
  'task:archive': { ok: boolean; message: string };
  'task:keep-from-race': { ok: boolean; message: string };
  'draft:list': TaskDraft[];
  'draft:add': { id: string };
  'draft:remove': void;
  'quick:start': void;
  'quick:new': { itemId: string };
  'quick:begin': void;
  'task:labels': void;
  'task:stage': void;
  'task:hand-to-folder': { ok: boolean; message: string };
  'task:take-from-folder': { ok: boolean; message: string };
  'task:bring-from-folder': { ok: boolean; message: string };
  'task:restart': void;
  'task:promote': { folder: string };
  'task:to-worktree': { moved: boolean; branch: string | null };
  'task:rename': void;

  'board:read': { text: string };
  'board:write': void;

  'agent:list': ThreadSummary[];
  't3:state': T3LinkState;
  't3:pair': void;
  't3:forget': void;
  't3:retry': void;
  't3:open': void;
  't3:secret-answer': void;
  't3:snooze-times': T3SnoozeTime[];
  't3:thread': void;
  'hosts:state': AgentHostCard[];
  'hosts:enable': void;
  'hosts:pair': void;
  'hosts:pair-quick': void;
  'hosts:forget': void;
  'hosts:retry': void;
  'hosts:open': void;
  'hosts:catalog': HostModelCatalog[];
  'agent:view': AgentView | null;
  'agent:goal': void;
  'agent:others': Array<{ presetId: string; name: string }>;
  'agent:providers': AgentProviderChoices;
  'agent:hand-over': void;
  'agent:second-opinion': { itemId: string };
  'agent:go-on': void;
  'agent:open-page': void;
  'agent:open-frame': void;
  'agent:frame-address': { address: string };
  'agent:picture': { data: string | null };
  'agent:drag-picture': Array<{ mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string; name: string }>;
  'agent:behind': BehindProcess[];
  'agent:behind-stop': void;
  'agent:behind-output': { text: string | null; cut: boolean };
  'agent:option': void;
  'agent:every': { id: string };
  'agent:secret-asks': SecretAsk[];
  'agent:secret-answer': void;
  'agent:secret-from': void;
  'secret:providers': { vaults: VaultId[] };
  'agent:usage': AgentUsage[];
  'agent:usage-ask': boolean;
  'agent:limits': HostLimits | null;
  'agent:answer-pick': Array<{ name: string; path: string }>;
  'diagram:draw': { svg: string | null; error: string | null };
  'agent:lend-menu': void;
  'agent:add-dir': { dirs: string[] };
  'agent:sandbox': void;
  'agent:remove-dir': { dirs: string[] };
  'terminal:lent-menu': void;
  'agent:take-back': void;
  'agent:take-over': void;
  'agent:keep-sign-ins': { keep: boolean };
  'agent:kept-sign-ins': string[];
  'workflow:list': Workflow[];
  'workflow:run': void;
  'workflow:decline': void;
  'workflow:stop': void;
  'workflow:close': void;
  'guide:state': GuideState;
  'guide:write': void;
  'task:words': { ok: true; commit: string; title: string; body: string } | { ok: false; message: string };
  'task:name': { ok: true; title: string; branch: string | null } | { ok: false; message: string };
  'task:branches': { list: string[] };
  'task:shelf': Array<{ root: string; repository: boolean; branch: string | null }>;
  'task:fetch-branch': { ok: true; ref: string } | { ok: false; message: string };
  'host-key:state': HostKeysView;
  'host-key:save': HostKeysView;
  'host-key:forget': HostKeysView;
  'agent:models': Array<{ presetId: string; name: string; models: AgentModel[] }>;
  'agent:resident': void;
  'float:show': void;
  'float:hide': void;
  'float:shot': void;
  'agent:send': void;
  'agent:interrupt': void;
  'agent:answer': void;
  'agent:configure': void;
  'agent:queue-edit': void;
  'agent:queue-send': void;
  'agent:rewind': { ok: boolean; message: string; text: string };
  'score:lines': ScoreLine[];
  'score:commits': ScoreCommit[];
  'threads:commits': CommitThreads;
  'threads:commit': { body: string; files: Array<{ path: string; added: number; removed: number }> };
  'score:bring-back': { itemId: string | null };
  'agent:asides': Array<{ id: string; at: number; until: number; files: boolean; turns: number }>;
  'agent:model-forget': void;
  'agent:fork': { itemId: string };
  'agent:fresh': void;
  'agent:restart': void;
  'agent:leave-undo': void;
  'approvals:forget': void;
  'harness:get': HarnessMap;
  'harness:propose': HarnessProposal;
  'harness:apply': { file: string };
  'harness:drop': void;
  'harness:audit': HarnessConflict[];
  'harness:use': HarnessUse;
  'harness:history': HarnessHistory | null;
  'harness:recommend': HarnessRecommendation;
  'agent:turn-files': Array<{ path: string; status: string }>;
  'agent:turn-diff': { diff: string };
  'agent:draft': void;
  'agent:snooze': void;
  'agent:stash': void;
  'stash:list': StashEntry[];
  'stash:add': StashEntry[];
  'stash:take': StashEntry | null;
  'stash:drop': StashEntry[];
  'agent:seen': void;
  'agent:image': { mediaType: string; data: string } | null;
  'agent:windows': { ok: true; list: WindowChoice[] } | { ok: false; message: string };
  'system:refused': void;
  'agent:window-shot': { note: string | null };
  'agent:catalog': AgentCatalog;
  'agent:installed': { installed: boolean };
  'agent:pulls': { list: PullRequestLine[]; message: string };
  'task:pulls': { list: PullRequestLine[]; message: string };
  'task:pull-threads': { threads: ReviewThread[]; message: string };
  'task:pull-comment': { ok: boolean; message: string };
  'task:pull-reply': { ok: boolean; message: string };
  'task:pull-resolve': { ok: boolean; message: string };
  'task:issues': { list: ProjectIssue[]; message: string };
  'agent:known': KnownAgent[];
  'agent:adopt': { presetId: string | null };
  'agent:find-files': FileMatch[];
  'agent:open-file': void;
  'task:open-file': void;
  'agent:open-terminal': void;
  'agent:paste-to-terminal': void;
  'agent:open-served': void;
  'agent:export': { path: string | null };
  /** Saved: what to show in Finder (an id main keeps for the path) and the file's name; null where the dialog was cancelled. */
  'chat:save': { id: string; name: string } | null;
  'chat:reveal': void;
  'agent:open-in': void;
  'agent:compact': { way: 'agent' | 'fresh' };
  'agent:token-limit': void;
  'agent:cli-sessions': Array<{ program: 'claude' | 'codex'; id: string; cwd: string; title: string; at: number }>;
  'agent:cli-folders': Array<{ folder: string; programs: string[]; sessions: number; at: number }>;
  'agent:plan-doc': { path: string };
  'agent:plan-build': void;
  'agent:plan-model': void;
  'inbox:list': InboxEntry[];
  'inbox:open': void;
  'inbox:read-all': void;
  'inbox:clear': void;
  'notify:try': void;
  'setup:begin': { show: boolean };
  'setup:end': void;
  'setup:look': SetupLook;
  'setup:import': BookmarkImportResult;
  'plugins:list': { installed: boolean; plugins: PluginView[]; skills: SkillView[] };
  'kit:view': KitView;
  'kit:plan': KitPlan;
  'kit:apply': { undoId: string };
  'kit:undo': void;
  'agent:cli-import': { itemId: string };
  /** The host a past session would go to, or why none can take it. */
  'agent:cli-import-to': { hostId: AgentHostId | null; name: string | null; why: string | null };
  'agent:helper-stop': void;
  'agent:shell': { output: string; code: number | null };
  'agent:sent': string[];
  'agent:preview': void;
  'agent:preview-stop': void;
  'agent:previews': Record<string, PreviewState>;
}

export type InvokeResponse<K extends InvokeChannel> = InvokeResponses[K];

export const invokeChannels = Object.keys(invokeSchemas) as InvokeChannel[];

/**
 * Channels the preload sends by itself and the page's `invoke` refuses: what they carry is made in the preload (the path
 * of a File the user dropped, which Electron gives only for a real file), so that the page cannot make it up.
 */
export const PRELOAD_ONLY_CHANNELS: ReadonlySet<InvokeChannel> = new Set<InvokeChannel>(['project-icon:drop']);

// ---------------------------------------------------------------------------
// Event channels: main -> renderer
// ---------------------------------------------------------------------------

export interface EventPayloads extends OrcaBotsEventPayloads {
  /** The dashboard changed: its board, a widget's data or state, an approval. */
  'dashboard:update': DashboardView;
  'state:update': AppStateSnapshot;
  'term:data': { sessionId: string; data: string };
  'term:exit': { sessionId: string; exitCode: number | null };
  'term:sessions': PtySessionInfo[];
  /** To the ask page: draw this question; put its card here; draw nothing. */
  'ask:show': AskShow;
  'ask:place': AskPlace;
  'ask:clear': { id: string | null };
  /** To the ask page: the keyboard came to the question by a command (F6); put it on an answer. */
  'ask:focus': { id: string };
  /** To the chrome page: say where this is, and go on saying it while it moves; no longer. */
  'ask:locate': { id: string; about: About };
  'ask:release': { id: string };
  /** To the chrome page: the tabs with a question that is not on screen (its page is behind): their rows are marked. */
  'ask:waiting': { itemIds: string[] };
  'download:update': DownloadInfo;
  'status:url': { itemId: string; url: string };
  /** What plays, for the strip at the foot of the left sidebar (main/now-playing.ts); null: nothing. */
  'media:update': NowPlaying | null;
  /** To the window of the page: the pointer over it meant that edge of the window (shared/edge-reach.ts). */
  'shell:edge': { itemId: string; side: 'left' | 'right' };
  /** To the window of the page: a newer picture of a page that plays a video under a peek's sheet (a JPEG data URL). */
  'layout:picture-frame': { itemId: string; image: string };
  'ui:command': { command: UiCommand };
  /** A new quick chat begins with these words as its first message (⌘T's "Ask in a new Quick Chat"). */
  'ui:ask-quick-chat': { words: string };
  /** Settings opens at this page (from the menu bar). */
  'ui:settings': { section: SettingsPage; heading?: string };
  'find:result': { itemId: string; activeMatchOrdinal: number; matches: number; finalUpdate: boolean };
  /** The palette found words in a conversation: its tab shows where (`entry`), and Find opens on the word. */
  'find:show': { itemId: string; text: string; entry: string };
  /** With the glass's setting, so that the palette is made of the glass the window shows. */
  'palette:open': { query: string; mode: PaletteMode; material: MaterialSettings; windowHeight: number; draft: boolean };
  /**
   * The palette's window was put away: the page goes back to its empty field, so that it opens on it; or, with `keep`,
   * it keeps ⌘T's unfinished text and rows drawn, which the next ⌘T in that space opens on.
   */
  'palette:closed': { keep: boolean };
  'theme:changed': { dark: boolean };
  'scheme:changed': SchemeChoice;
  /** The space's menu asked for its colour palette. */
  'ui:space-colour': { spaceId: string };
  /** The space's menu asked for its icons. */
  'ui:space-icon': { spaceId: string };
  /** A project's menu asked for its icons. */
  'ui:project-icon': { groupId: string };
  /** A folder's menu asked for its colour. */
  'ui:folder-colour': { groupId: string };
  /** What every project wears, by its folder: sent whenever one changes. */
  'project-icons:update': ProjectIcons;
  /** The right sidebar's order by hand, every place's list: sent whenever one changes. */
  'right-order:update': RightOrder;
  /** Move Up or Move Down chosen in a row's menu (`token`: the one the row's menu was asked with). */
  'ui:order-move': { token: string; by: -1 | 1; keys: boolean };
  /** `run`: Return follows the paste (a code block's Run in terminal, on the user's press). */
  'term:paste': { sessionId: string; text: string; run?: boolean };
  /** The window is about to go: a board that changed a moment ago is to be written now (answered with `boards:kept`). */
  'boards:keep': null;
  /** A board's file changed on disk (another program wrote it): its tab reads it again. */
  'board:changed': { itemId: string };
  /** Development only: composited screenshots draw web-view captures into the chrome page. */
  'dev:snapshot': { panes: Array<{ itemId: string; image: string }>; overlay: string | null; ask: { image: string; x: number; y: number; width: number; height: number } | null };
  'settings:changed': Settings;
  'ext:changed': ExtensionSummary[];
  /** A line the window says for a moment; with `undo`, it offers to bring a conversation that was just settled back, or a project just archived. */
  'toast': { message: string; undo?: { threadId: string } | { unarchive: string; hostId?: string | null; all?: boolean } | { unarchiveMany: string[] } };
  /** What the right sidebar's Archived holds, whenever that changed. */
  'archive:area': ArchiveArea;
  /** `paneId`: the pane of a split terminal tab the menu was opened on; absent: the one with the keyboard. */
  'term:menu-action': { itemId: string; action: TerminalMenuAction; paneId?: string };
  'term:tail': { sessionId: string; tail: string[]; lastOutputAt: number };
  /** The tasks that are not put away, whenever the list or one of them changed. */
  'tasks:update': Task[];
  /** The tab of a task's agent asked for its task (its menu): the Tasks page opens at it. */
  'task:show': { taskId: string };
  /** A project's evals changed (a run made, a cell checked). */
  'evals:update': { folder: string };
  /** A step was recorded in a conversation's turn: how many it has now. */
  'recording:update': { threadId: string; turnId: string; steps: number };
  /** The lent tabs an agent drives now (main/driving.ts): each with the conversation that drives it and its title. */
  'agent:driving': DrivenTab[];
  /** The conversations that keep their lent tabs' sign-ins on this Mac, whenever that changed. */
  'agent:kept-sign-ins': string[];
  /** The user pressed on a page an agent drives: the keyboard goes to that page's Stop. */
  'agent:drive-focus': { itemId: string };
  /** A project's wiki began to be written, or was written. */
  'project:wiki-written': { folder: string };
  /** A conversation's own window asks the main window for its review, its harness or its agent's page. */
  'conversation:handed': { itemId: string; what: 'review' | 'turn' | 'harness' | 'setup'; threadId?: string; turnId?: string | null };
  /** A review's own window hands something to the main window (the tab is in front already). */
  'review:handed': { what: 'tab' | 'comment' | 'new-task'; itemId?: string; text?: string };
  /** The terminals (tab ids) that are in windows of their own: their panes here say so. */
  'terminal:out': { itemIds: string[] };
  /** Every conversation in a line, whenever what the sidebar shows of one changed. */
  'agents:update': ThreadSummary[];
  /** A host's link changed its state (Settings › Agents shows one block per host): every host's card. */
  'hosts:update': AgentHostCard[];
  /** What was told while the user looked elsewhere, newest first (the inbox at the foot of the sidebar). */
  'inbox:update': InboxEntry[];
  /** Each conversation whose project has a dev server (Preview), by its id: what its bar shows. */
  'previews:update': Record<string, PreviewState>;
  /** The tasks that come again, whenever the list changed or one of them ran. */
  'schedules:update': ScheduleView[];
  /** The door was opened or closed, or its rules changed. */
  'door:update': DoorView;
  'review:update': { taskId: string };
  /** The host of a conversation says its branch, its working tree or its pull request moved (T3 Code's git status stream, its shell row): the review reads again. */
  'task:t3-vcs': { taskId: string };
  'ui:labels': { itemId: string };
  /** T3's Custom… snooze from a row's menu: the conversation's own menu opens with its field for the time. */
  'ui:snooze-custom': { itemId: string };
  'drafts:update': TaskDraft[];
  'agent:kept-unread': { threadId: string };
  /**
   * A new quick chat's first message is being begun by its host: its empty tab shows the words as the
   * user's bubble at once and stays the chat's one tab; `words: null` when the host refused, and the words go back into its field.
   */
  'quick:starting': { itemId: string; words: string | null };
  /** The pointer that marks a page came, went, or counts another mark. */
  'marks:update': MarksView | null;
  /** Start a Conversation About This Page (the Agent menu of a page's bar): the New Task card opens with these words in its field. */
  /** `clip`: what of the page or the board goes beside the card's field, as a chip. */
  'page:converse': { text: string; clip?: ContextClip };
  /** A page's conversation panel was opened by the user: its field takes the keyboard; `keys`: by a key, no motion. */
  'pagechat:focus': { itemId: string; keys: boolean };
  /** An element of a page was marked for a conversation: its number, what it is called, and what the agent is told of it. */
  'agent:mark': { threadId: string; n: number; name: string; words: string };
  /** A mark was taken off on the page itself. */
  'agent:unmark': { threadId: string; n: number };
  /** A prompt link was followed: the New Task card opens with its draft (it starts nothing by itself). */
  'task:draft': { prompt: string; folder: string | null; presetId: string | null; model: string | null; hidden: boolean; repo: string | null; repoFound: boolean; onTop: { id: string; title: string } | null };
  /** The workflows agents asked for changed (asked, a phase, a task's end, how one ended). */
  'agent:workflows': Workflow[];
  'guide:update': { taskId: string };
  /** Something the score shows of a conversation changed beside the conversation itself: a summary was written, or what was put aside. */
  'score:update': { threadId: string };
  /** A lead's team said or did something: its record is read again. */
  'team:update': { lead: string };
  /** The field over any app came up again: what is open is read anew, and the keyboard goes to its field. */
  'float:shown': { at: number; picture?: FloatPicture; problem?: string };
  'host-keys:update': HostKeysView;
  /** A program reported its plan's usage: every program's, as known now. */
  'agent:usage': AgentUsage[];
  /** What a conversation's agent asks for in secret changed (main/agent/secret-asks.ts). */
  'agent:secret-asks': { threadId: string; asks: SecretAsk[] };
  /** What an agent left running changed (main/agent/behind.ts). */
  'agent:behind': { threadId: string; processes: BehindProcess[] };
  /** One thing that happened in one conversation, numbered: the page applies them in order on what `agent:view` gave. */
  'agent:event': { threadId: string; seq: number; event: AgentEvent };
  /** Something of a page for a conversation's field (a page's menu asked): words to write there, or a picture to go with the next message. */
  /** What a page, a board or a window hands a conversation: one chip beside its field. */
  'agent:clip': { threadId: string; clip: ContextClip; toast?: string };
  'agent:insert': { threadId: string; text: string; /** Said in the toast instead of the usual words, also while the conversation is in view (the send picker's "Sent to …"). */ toast?: string };
  /** A terminal's menu asked: what is selected in that terminal goes to the conversation's field, as it was printed. */
  'agent:quote-from': { itemId: string; threadId: string; text?: string };
  'agent:attach': { threadId: string; mediaType: 'image/png' | 'image/jpeg'; data: string; text?: string; app?: string; title?: string };
  'pw:changed': { hosts: string[] };
  'card:changed': { count: number };
  'fill:show': FillShow;
  'fill:active': { id: string; index: number };
  'fill:clear': { id: string | null };
  'picker:show': PickerShow;
  /** A key pressed on the page while the picker is up and the page kept the keyboard (opened from the page's menu by the pointer). */
  'picker:key': { id: string; key: string; shift: boolean };
  'picker:clear': { id: string | null };
  /** To the chrome page: the page whose bar's Agent button has the picker open (null: none); `back`: that button takes the keyboard back. */
  'picker:state': { itemId: string | null; back: string | null };
  'update:status': UpdateStatus;
  /** The window gained or lost the user's attention (timers that wait for the user pause meanwhile). */
  'window:focus': { focused: boolean };
  /** A native menu asked for an inline rename in the sidebar. */
  'ui:rename': { kind: 'group' | 'space' | 'bookmark' | 'bookmark-folder' | 'split' | 'dashboard'; id: string };
}

export type TerminalMenuAction = 'copy' | 'paste' | 'select-all' | 'clear' | 'find' | 'ask-command';

export type EventChannel = keyof EventPayloads;

export const eventChannels = [
  'dashboard:update',
  'state:update',
  'term:data',
  'term:exit',
  'term:sessions',
  'ask:show',
  'ask:place',
  'ask:clear',
  'ask:focus',
  'ask:locate',
  'ask:release',
  'ask:waiting',
  'download:update',
  'status:url',
  'media:update',
  'shell:edge',
  'layout:picture-frame',
  'ui:command',
  'ui:ask-quick-chat',
  'ui:settings',
  'find:result',
  'find:show',
  'palette:open',
  'palette:closed',
  'theme:changed',
  'scheme:changed',
  'ui:space-colour',
  'ui:space-icon',
  'ui:project-icon',
  'ui:folder-colour',
  'project-icons:update',
  'right-order:update',
  'ui:order-move',
  'term:paste',
  'boards:keep',
  'board:changed',
  'dev:snapshot',
  'settings:changed',
  'ext:changed',
  'toast',
  'archive:area',
  'term:menu-action',
  'term:tail',
  'tasks:update',
  'task:show',
  'conversation:handed',
  'review:handed',
  'terminal:out',
  'recording:update',
  'agent:driving',
  'agent:kept-sign-ins',
  'agent:drive-focus',
  'evals:update',
  'project:wiki-written',
  'agents:update',
  'hosts:update',
  'previews:update',
  'inbox:update',
  'schedules:update',
  'door:update',
  'review:update',
  'task:t3-vcs',
  'ui:labels',
  'ui:snooze-custom',
  'drafts:update',
  'agent:kept-unread',
  'quick:starting',
  'marks:update',
  'page:converse',
  'pagechat:focus',
  'agent:mark',
  'agent:unmark',
  'agent:behind',
  'agent:secret-asks',
  'agent:usage',
  'task:draft',
  'host-keys:update',
  'float:shown',
  'agent:workflows',
  'guide:update',
  'score:update',
  'team:update',
  'agent:event',
  'agent:insert',
  'agent:clip',
  'agent:quote-from',
  'agent:attach',
  'pw:changed',
  'card:changed',
  'fill:show',
  'fill:active',
  'fill:clear',
  'picker:show',
  'picker:key',
  'picker:clear',
  'picker:state',
  'ui:rename',
  'update:status',
  'window:focus',
  ...orcaBotsEventChannels,
] as const satisfies readonly EventChannel[];

/**
 * The preload lets only the channels above through, and `api.on` of one that is not there throws while the page
 * starts (everything after it in the page's start does not run). An event without its channel is a type error here,
 * which names it.
 */
type UnlistedEvent = Exclude<EventChannel, (typeof eventChannels)[number]>;
export const everyEventListed: [UnlistedEvent] extends [never] ? true : UnlistedEvent = true;

// ---------------------------------------------------------------------------
// The bridge the preload exposes as `window.mozel`
// ---------------------------------------------------------------------------

type InvokeArgs<K extends InvokeChannel> = InvokeRequest<K> extends undefined ? [] : [payload: InvokeRequest<K>];

