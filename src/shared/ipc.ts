// The IPC contract between the chrome renderer and the main process: channel names, request schemas (validated in
// main), response types, and main-to-renderer event payloads. The preload forwards only the channels listed here.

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

/** A window captured by the system-wide key for the floating field: its image (base64), its app and its title. */
export interface FloatPicture {
  mediaType: 'image/jpeg';
  data: string;
  app: string;
  title: string;
  /** Its text, read through the system's accessibility API where Mozel is allowed to. */
  text?: string;
}

interface LoadError {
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
  /** A video plays on the page (so it can go into its own window), and whether it is in one now. */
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
   * The favorite or bookmark this tab belongs to (opened from there, or put there while open). It is shown there (the
   * tile, the bookmark's row) instead of in the tab list. At most one of the two; null for an ordinary tab (shared/home.ts).
   */
  favoriteId: string | null;
  bookmarkId: string | null;
  /**
   * An agent's tab: in its conversation's own in-memory profile, without the user's sign-ins. `lent`: the agent may drive
   * it now (main/agent-browser.ts); when taken back it stays in that profile. Null for the user's tabs.
   */
  agent: { threadId: string; lent: boolean } | null;
  /**
   * The page's own conversation (shared/page-chat.ts): one per tab, created the first time the user asks about the page
   * and kept while the tab lives; shown in a panel at the right of its pane while `open`. Absent or null: none.
   */
  pageChat?: PageChat | null;
  /** The conversation it was last sent to from the Agent picker; absent or null: none. */
  sent?: SentTo | null;
  /** The user moved it out of its project's tray after a send, so later sends leave it in place. */
  stayPut?: boolean;
}

/**
 * The conversation a page or board was last sent to from the picker: its row in the left sidebar shows that
 * conversation's figure, and pressing it opens the conversation. `title` is the conversation's title at that time.
 */
export interface SentTo {
  threadId: string;
  title: string;
  at: number;
}

/** A tab's page conversation, as the tab stores it. */
export interface PageChat {
  threadId: string;
  /** Its panel is shown beside the page. */
  open: boolean;
  /** The address the agent was last told ('' before the first question); a different document is sent with the next question. */
  about: string;
}

/**
 * A board's own conversation (main/board-chat.ts): a T3 thread beside the board's pane. `path`: the board's file (its
 * tab's `path`); `about`: the board's signature when last sent ('' before the first message); a changed board is sent
 * with the next message.
 */
export interface BoardChat {
  threadId: string;
  open: boolean;
  about: string;
  path: string;
  /** Turns whose drawing landed on the board (the last hundred), so none is drawn twice, also across restarts. */
  drawn?: string[];
}

export interface PasswordEntry {
  id: string;
  host: string;
  username: string;
  /** The account next to the name, when the sign-in asks for one (an account id or alias, a tenant). */
  account?: string;
  updatedAt: number;
}

/** A saved payment card as the chrome page sees it: never its number or security code (main/cards.ts). */
export interface CardEntry {
  id: string;
  brand: string;
  last4: string;
  /** 1 to 12, or 0 when saved without one. */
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
  /** For a login from another host of the site, that host; for a card, its expiry and nickname; otherwise empty. */
  detail: string;
  /** A login stored under another host of the site: labelled as such, and filled only when picked. */
  other: boolean;
}

/** What the fill view draws: the rows, and where its card sits inside the view. */
export interface FillShow {
  id: string;
  kind: 'login' | 'card';
  rows: FillRow[];
  card: { x: number; y: number; width: number; height: number };
  above: boolean;
  /** The row the keyboard is on (-1: none). */
  active: number;
  /** The field got the keyboard by a key press, so the list appears without motion. */
  still: boolean;
}

/** What of a page the send picker sends (main/send-picker.ts). */
export type PickerAction = 'address' | 'picture' | 'point' | 'selection' | 'element' | 'board';

/** One conversation the picker offers: its figure as the sidebar draws it, title, program and mark. */
export interface PickerRow {
  threadId: string;
  title: string;
  /** The agent's program by its preset's name (Claude Code, Codex); '' when unknown. */
  program: string;
  /** Its figure; null for a conversation without a task (drawn as the agent's tile). */
  figure: { level: FigureLevel; team: number; face: number } | null;
  /** Its mark, as the sidebar's figure shows it: working, waiting for the user, stopped on an error, quiet. */
  bead: Bead;
  /** Its lead's hue in the window (renderer/lib/team-hue.ts: 0 to 7), or null for the ink colour. */
  tone?: number | null;
  /** A child shown under its lead (the row above it), as in the sidebar's nest. */
  under?: boolean;
}

/** The conversations of one project folder of the page's space, or of no project (`project` false). */
export interface PickerGroup {
  key: string;
  name: string;
  project: boolean;
  /** The project's icon; null for the cube, or no project. */
  icon: ProjectMark;
  rows: PickerRow[];
}

/** One thing the picker can send: a short name beside the icons, and its screen reader and tooltip text. */
export interface PickerActionView {
  id: PickerAction;
  name: string;
  says: string;
}

/** What the picker view draws, and where its card sits inside the view. */
export interface PickerShow {
  id: string;
  card: { x: number; y: number; width: number; height: number };
  above: boolean;
  /** The x offset, in the card's points, of the point on its top (or bottom, `above`) it hangs from and animates in from. */
  ox: number;
  actions: PickerActionView[];
  chosen: PickerAction;
  groups: PickerGroup[];
  /** The default target (the first row): highlighted, and where Return sends. */
  selected: string | null;
  /** The conversation the pointer on this page belongs to: pointing goes to it only. */
  pointOwner: string | null;
  /** The page described in words, for the start row and the picker's label. */
  page: string;
  /** Opened by a key: no motion, and the keyboard cursor is drawn from the start. */
  still: boolean;
  /** The first row, Ask About This Page: who answers ("Claude Code · Haiku"); null when the page cannot be asked about. */
  chat: { says: string } | null;
  /** What it was opened for: a page (the default) or a board (named in the start row). */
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
  /** The tmux session to reattach after a restart (persistent sessions on). */
  tmuxName: string | null;
  /** The conversation (thread) it was opened beside; it stands in that agent's nest in the list. */
  of?: string | null;
  /** More terminals inside this tab, split right or down, each running its own program. Absent or null: one terminal. */
  panes?: TerminalPanes | null;
}

/** One extra terminal inside a terminal tab: its own program, started in the folder of the one it was split from. */
export interface TerminalPane {
  id: string;
  /** '' on disk: the pane gets a new session when Mozel starts, like the tab's own terminal. */
  sessionId: string;
  cwd: string;
  /** Its tmux session, when sessions persist (Settings › Terminal). */
  tmuxName: string | null;
}

/**
 * A terminal tab split into panes (shared/term-panes.ts): a tree whose leaves are the tab's own id (the tab's
 * `sessionId`, `cwd`, `tmuxName`) and the ids of `list`.
 */
export interface TerminalPanes {
  root: Tree<string>;
  list: TerminalPane[];
  /** The leaf whose terminal has the keyboard; with `view` 'one', the shell shown. */
  focus: string;
  /**
   * How the shells are shown: 'one' at a time under a strip of their names, in tree leaf order; 'split' (or absent, for
   * tabs saved in an older format) all at once, laid out by the tree.
   */
  view?: ShellView;
}

export type ShellView = 'one' | 'split';

/** A board (shared/board.ts): one file, drawn in a pane by components/board-pane.ts. */
export interface BoardItem {
  kind: 'board';
  id: string;
  /** The file's full path, with the system's separators. */
  path: string;
  title: string;
  pinned: boolean;
  /** Its own conversation; absent for a board never asked about. */
  boardChat?: BoardChat | null;
  /** As for a page: the conversation it was last sent to, and whether the user moved it out of its tray. */
  sent?: SentTo | null;
  stayPut?: boolean;
}

/** A conversation with an agent, drawn by Mozel (shared/agent.ts). The main process keeps the thread; the tab names it. */
export interface AgentItem {
  kind: 'agent';
  id: string;
  threadId: string;
  title: string;
  pinned: boolean;
  presetId: string;
  cwd: string;
  /** The conversation (thread) it was branched from; it stands in that agent's nest in the list. */
  of?: string | null;
  /** Its nest in the project's folder is open (kept across restarts). */
  nestOpen?: boolean;
  /**
   * A quick chat kept as a favorite is shown at its tile, like a page's tab (shared/home.ts); a project's conversation
   * stays in its folder and its tile leads there.
   */
  favoriteId?: string | null;
  /**
   * A quick chat (a conversation for no project): it stands among the left sidebar's tabs like a page, in no folder. A tab
   * whose thread starts with `draft-` is a quick chat not yet begun: its first message begins it (`quick:begin`), and the
   * same tab is then bound to the host's thread.
   */
  quick?: boolean;
}

/** A split saved into Favorites or Bookmarks, re-created from its slots when opened. */
export interface SavedSplit {
  name: string;
  root: Tree<SceneSlot>;
}

/** One member of a saved folder: a tab as a slot, or a split as a saved split. */
export type SavedMember = { kind: 'tab'; slot: SceneSlot } | { kind: 'split'; split: SavedSplit };

/** A folder of tabs saved into Favorites, re-created from its members in order when opened. */
export interface SavedFolder {
  name: string;
  members: SavedMember[];
  /** The project a project folder stands for; reopened, it becomes that project's folder (absent: a plain folder). */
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
  /** The space it belongs to; null means it is shown in every space. */
  spaceId: string | null;
}

/** A saved page or split in the sidebar's Bookmarks list, optionally inside a named folder. */
export interface Bookmark {
  id: string;
  /** Empty for a saved split. */
  url: string;
  title: string;
  favicon: string | null;
  /** Folder path; nested folders are joined with "/" ("Work/Docs"). */
  folder: string | null;
  split: SavedSplit | null;
  /** The space whose bookmarks it belongs to. */
  spaceId: string;
}

/** Pane arrangements of the content area. `single` shows only the active item. */
export type LayoutKind = 'single' | 'columns' | 'rows' | 'triple' | 'grid';

/**
 * A split tree (shared/layout.ts) plus its leaves in reading order. Main derives `itemIds` from `root` and keeps it in
 * sync, so callers can ask which items are shown without walking the tree.
 */
export interface PaneLayout {
  root: Tree<string>;
  itemIds: string[];
  /** The split this layout belongs to. */
  splitId: string;
}

/**
 * A split is a sidebar entry like a tab: a named, collapsible block of panes that can be renamed, reordered, put in a
 * folder, saved as a favorite or bookmark, and closed as one. A space may hold several; the one holding the active item
 * is shown (`Space.layout`).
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
  /** The favorite this split is the open form of (saved there or opened from there); its tile shows this split. Null: none. */
  favoriteId: string | null;
}

export type SceneSlot =
  | { kind: 'web'; url: string; title: string }
  | { kind: 'terminal'; presetId: string; cwd: string; title: string }
  | { kind: 'board'; path: string; title: string }
  /** A conversation is not saved with a scene: reopened, it is a new one with the same agent in the same folder. */
  | { kind: 'agent'; presetId: string; cwd: string; title: string };

/**
 * A project page (each feature opens under the folder, and from the folder's main page): overview, changes and pull
 * requests, automations, and so on. A tab in the project's folder drawn by the chrome page; one of each per project.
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
   * A page of one agent (its Agent setup), standing in that agent's nest. Null or absent for the project's own screen: one
   * tab that moves between pages and stands for the folder's head.
   */
  threadId?: string | null;
}

export type Item = WebItem | TerminalItem | BoardItem | AgentItem | ProjectItem;

/** A space's view of its list: the focus on one project (from its folder's menu, ended by the lock); null is everything. */
export type SpaceLens = { kind: 'project'; groupId: string };

export interface Space {
  id: string;
  name: string;
  /** A short glyph (an emoji or up to two characters) shown before the name; null for none. */
  glyph: string | null;
  /**
   * A built-in icon (shared/space-icons.ts) its disc shows instead; null for none. A space has an icon or a glyph, never
   * both; with neither, its disc shows its first letter.
   */
  icon: SpaceIconId | null;
  /**
   * The space's colours: its main colour ('#rrggbb'; null for the built-in palettes, Midnight and Sunny) and its accent,
   * Auto (null) or chosen. Attention and destructive colours are always Auto, derived from these two (`attention` and
   * `destroy` in an older state file are ignored).
   */
  colour: string | null;
  accent: AccentSetting | null;
  /** In-memory session: no cookies, cache or history persisted; web tabs are not saved. */
  private: boolean;
  itemIds: string[];
  activeItemId: string | null;
  projectRoot: string | null;
  /** The split holding the active item, as the stage shows it (derived from `splits`). */
  layout: PaneLayout | null;
  splits: Split[];
  /** Named, collapsible folders in the sidebar; `groupOf` maps an item id or a split id to its folder. */
  groups: TabGroup[];
  groupOf: Record<string, string>;
  /** The view its list is shown through; null for everything. Remembered across restarts. */
  lens: SpaceLens | null;
  /** The order its list is shown in (shared/list-order.ts). A view only: the arranged order (`itemIds`) stays. Remembered. */
  order: ListOrder;
  /** The sections of its list that are folded (by pressing a section's sign). Remembered. */
  folds: SectionName[];
}

/** A host's own section (its projects under its mark); one per known host, shown while the host is on. */
export const HOST_SECTIONS = ['host:t3', 'host:orca'] as const satisfies readonly `host:${AgentHostId}`[];
type HostSectionName = (typeof HOST_SECTIONS)[number];
export const hostSection = (hostId: AgentHostId): HostSectionName => `host:${hostId}`;
/**
 * The kinds under a host's head in the right sidebar: Orca's Bot teams, Bots and Agents, T3 Code's Agents. Each folds
 * on its own, stored with the hosts' folds (`shell.projectFolds`).
 */
const KIND_SECTIONS = ['host:orca:teams', 'host:orca:bots', 'host:orca:agents', 'host:t3:agents'] as const;
export type KindSectionName = (typeof KIND_SECTIONS)[number];
export const SECTION_NAMES = [...HOST_SECTIONS, 'projects', 'trays', 'bookmarks', 'pinned', 'browsing', ...KIND_SECTIONS] as const;
export type SectionName = (typeof SECTION_NAMES)[number];

export interface TabGroup {
  id: string;
  name: string;
  collapsed: boolean;
  /** The favorite this folder is the open form of, as for a split; null for none. */
  favoriteId: string | null;
  /**
   * The project this folder stands for (a folder on disk, usually a repository checkout): the tabs of its tasks gather
   * here, and its head starts a new one. Null for a plain folder. Anything else the user puts in it stays an ordinary tab.
   */
  root: string | null;
  /**
   * The project (by root folder) whose tray this folder is, in the left sidebar under the trays' rule: what that
   * project's agents made and the pages kept for it. Never has a root of its own; absent for a plain or project folder.
   */
  tray?: string;
  /** When each of a tray's tabs and splits landed in it (ms), which picks the day folder it stands under. */
  landed?: Record<string, number>;
  /** A tray's day folders folded (true) or opened (false) by the user, by `YYYY-MM-DD`; absent: by age. */
  dayFolds?: Record<string, boolean>;
  /** A project's fold in each host's own section; a host absent here follows `collapsed`. */
  hostFolds?: Partial<Record<AgentHostId, boolean>>;
  /** The colour of its sign (shared/mark-colour.ts); absent: the row's ink. A project's mark keeps its own colour, keyed by its folder. */
  colour?: string;
}

export interface AppStateSnapshot {
  spaces: Space[];
  activeSpaceId: string;
  items: Record<string, Item>;
  /** What the open space shows: the favorites shared by every space, then its own. */
  favorites: Favorite[];
  bookmarks: Bookmark[];
  /** The open space's collapsed bookmark folders. */
  collapsedFolders: string[];
  canReopen: boolean;
  /** Item id to when it was last brought to the front (ms), for the list's time orders. */
  lastActive: Record<string, number>;
  /** Spaces shown by another window; choosing one brings that window to the front. */
  elsewhere?: string[];
  /** The right sidebar's pinned rows (per profile); absent in a hand-made snapshot. */
  pinboard?: PinboardEntry[];  /** The projects archived with Mozel's own mark; absent in a hand-made snapshot. */
  archivedProjects?: ArchivedProject[];
}

export interface SiteInfo {
  origin: string;
  secure: boolean;
  permissions: Array<{ permission: string; allowed: boolean }>;
  /** Tracker and ad requests blocked on the current page. */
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
type SessionStatus = 'running' | 'idle' | 'exited';

/** What Claude Code reported through its hooks (workspace log), when the session is one of its runs. */
interface AgentState {
  /** thinking: working on a reply; tool: running a tool; waiting: needs the user; done: the session ended. */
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
  /** Hook-based state when known (Claude Code); null when judged from output activity only. */
  agent: AgentState | null;
  /**
   * The AI CLI holding the terminal (its command name, such as "claude" or "codex"), or null when the shell waits at its
   * prompt or another program runs. Looked up when the session goes quiet and when hooks report (shared/ai-cli.ts); the
   * reply strip rises only for an AI's answer.
   */
  ai: string | null;
  /** The tmux session name when the shell runs inside Mozel's tmux server (survives restarts). */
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
  /** When a line was last sent to it (Enter in its terminal, a reply from the strip); 0 for never. */
  lastSubmitAt: number;
  /**
   * True when the shell itself holds the terminal (waiting at its prompt), false when a program runs in its foreground,
   * null or absent when unknown (not checked yet, Windows, ended). Looked up when the session goes quiet, like `ai`.
   */
  atPrompt?: boolean | null;
  /**
   * Inside tmux, the pane's own state (the stream shows only tmux's): a program drew on the alternate screen, reads the
   * mouse, or the pane is in copy mode. Asked of tmux when its output pauses; absent outside tmux and until then. The
   * terminal's line editing depends on it (renderer/components/terminal-editing.ts).
   */
  pane?: TmuxPaneState | null;
  lastLine: string;
  /** The last few visible output lines (the Sessions page's live tail). */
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
  /** How the program is driven (shared/agent.ts `driverOf`); absent: automatic, by the program's name. */
  driver?: PresetDriver;
  /** A profile: what a conversation with it starts with when nothing else is chosen. Absent: the program's own model, asking first, no plan first. */
  model?: string;
  access?: AgentAccess;
  plan?: boolean;
  /** When to use it, in the user's words. An agent that may start tasks sees the profiles that have this and may choose one by name. */
  use?: string;
  /** Extra environment for its program as KEY=value lines (Settings › Agents), stored in Mozel's settings file as written. */
  env?: string[];
  /** The user's name for another account of its program (its own settings folder, named in `env`). */
  account?: string;
}

/** The agents Mozel names (not a setting): the login shell, and the two agents a host has a provider for. A task names one by id; a terminal always opens the login shell. */
export const AGENT_PRESETS: readonly AgentPreset[] = [
  { id: 'shell', name: 'Shell', kind: 'shell', command: '', args: [] },
  { id: 'claude', name: 'Claude Code', kind: 'agent', command: 'claude', args: [] },
  { id: 'codex', name: 'Codex', kind: 'agent', command: 'codex', args: [] },
];

/** An agent Mozel knows by name, as the desk shows it: whether its program is installed, and the preset that starts it. */
interface KnownAgent {
  id: string;
  name: string;
  command: string;
  found: boolean;
  presetId: string | null;
  /** The install command when it is not installed (shared/agent-setup.ts); null when Mozel knows none. */
  install: string | null;
}

/** The T3 Code link as Settings › Agents shows it (main/t3/link.ts), in the shape every host uses (shared/agent-hosts.ts). */
type T3LinkState = AgentHostState;

/** A conversation as a page first shows it: the thread, and what its agent can do and offers. */
export interface AgentView {
  thread: AgentThread;
  /** The number of the last event already included in `thread`. */
  seq: number;
  capabilities: AgentCapabilities;
  catalog: AgentCatalog;
  agent: string;
}

/**
 * What the review knows of a task's pull request: whether the host's program is installed, whether the call succeeded
 * (with the program's own message when it did not), and the pull request, null when the branch has none.
 */
export interface TaskPullRequest {
  available: boolean;
  ok: boolean;
  message: string;
  pr: PullRequest | null;
}
/**
 * The pointer that marks page elements for a conversation (shared/page-element.ts), as the page sees it: which page,
 * for whom, how many marks its next message has, and whether a press on the page marks now (pointer on) or the marks
 * only wait for their message.
 */
export interface MarksView {
  itemId: string;
  threadId: string;
  title: string;
  count: number;
  pointing: boolean;
}
/** Mozel's browser tools for T3 Code's agents, as Settings shows them. */
export interface BridgeState {
  on: boolean;
  /** The bridge script Mozel wrote into its profile (with ~ for home); null until the switch was on with the door open. */
  script: string | null;
  /** Per agent: the lines to paste, the file Mozel writes on Write (with ~), and whether the entry exists. */
  agents: Array<{ id: 'claude' | 'codex'; name: string; lines: string; file: string; entry: 'none' | 'ours' | 'other' | 'unreadable' }>;
}

/** A lent tab an agent is driving. */
export interface DrivenTab {
  itemId: string;
  threadId: string;
  title: string;
  /** The agent's program name ("Claude", "Codex") as the bar shows it; '' when unknown. */
  agent?: string;
  /** The team hue of its cursor, the pane's rim and the bar (0 to 7, `--team-N`). */
  tone?: number;
  /** The user took the tab over (Take Over): the agent waits, and the user's pointer and keyboard reach the page. */
  paused?: boolean;
}

/** The door's state for the page (shared/door.ts): whether it is open and on which port. */
export interface DoorView {
  open: boolean;
  port: number | null;
}
/** A recurring task for the page: its rule and when it is next due. */
export type ScheduleView = Schedule & { next: number };
/** A script's own key: its plain name, as the project or the user names it, and the key. */
export interface ScriptKey {
  name: string;
  key: string;
}

export interface TaskContext {
  /** The folder asked about, else the open project's; null when there is neither. */
  folder: string | null;
  /** Whether that folder is in a Git repository, its branch, and whether it has a commit to start a worktree from. */
  repository: boolean;
  branch: string | null;
  canIsolate: boolean;
  /** The presets that start an agent. */
  presets: AgentPreset[];
  /** The parent of no-project tasks' folders: a front folder equal to this marks such a task. */
  scratch: string;
  /** What the last task started with (agent, location, permissions, model); the card starts from it. */
  last: TaskLast | null;
}

/** The start choices of a task remembered for the next one. */
export interface TaskLast {
  presetId: string;
  isolation: 'worktree' | 'local';
  access: 'supervised' | 'accept-edits' | 'auto' | 'full' | null;
  plan: boolean;
  model: string | null;
  /** The agent chosen on the desk's chip: host, provider, model, effort; absent or null: the host's default. */
  agent?: AiChoice | null;
}

export interface PermissionPrompt {
  requestId: string;
  itemId: string | null;
  origin: string;
  permission: string;
  detail: string | null;
  /** The answer may be remembered for this origin (never in a private space, never for a one-time permission). */
  rememberable: boolean;
}

export interface ExternalPrompt {
  requestId: string;
  itemId: string | null;
  url: string;
  /** The page that wants to hand the link to another app; 'typed' when the user typed it. */
  origin: string;
  /** The answer may be remembered for this origin and scheme (never in a private space). */
  rememberable: boolean;
}

type DownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted';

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

/** An open issue of a project, from its host (or Linear, by name); a task's card can start from one. */
export interface ProjectIssue {
  number: number;
  /** Linear's identifier (ENG-12); on GitHub, the number. */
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
  /** The previous run did not quit cleanly (the crash log has details). */
  uncleanExit: boolean;
  /** The parent of quick chats' folders (tasks without a project). */
  scratch: string;
  /** The stable channel's feed this build reads (baked in by scripts/package.mjs; the default when run from source). */
  stableFeed: string;
}

export interface PerfReport {
  /** Milliseconds since process start: ready, window-shown, chrome-loaded, state-restored, first-render. */
  marks: Record<string, number>;
  processes: Array<{ type: string; name: string; memoryMB: number; cpu: number }>;
  totalMB: number;
}

/**
 * The updater's state (main/updater.ts). `off`: automatic checks are off; Check now still works. `idle`: checked,
 * nothing to fetch; `latest` is the feed's current release when it differs from this build (Squirrel would not move to it).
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
 * The colour of what waits for the user (a tab's mark, a space's disc, the reply strip, the Agents count): Auto
 * (derived from the main colour, shared/scheme.ts `autoAttention`), a fixed hue, or the accent.
 */
export type AttentionSetting = 'auto' | 'amber' | 'red' | 'violet' | 'blue' | 'green' | 'accent';
export const ATTENTIONS: readonly AttentionSetting[] = ['auto', 'amber', 'red', 'violet', 'blue', 'green', 'accent'];
/** The colour of irreversible actions (a destructive question's button and sign); Auto is a red that reads on the main colour. */
export type DestroySetting = 'auto' | 'red' | 'rose' | 'amber';

/** What the chrome's colours derive from now (the active space's choice, else Appearance settings); every chrome page builds its scheme from it (shared/scheme.ts). */
export interface SchemeChoice {
  /** The main colour, '#rrggbb'; null for the stylesheet's own palettes (Midnight, Sunny). */
  seed: string | null;
  accent: AccentSetting;
  attention: AttentionSetting;
  destroy: DestroySetting;
}
export const ACCENTS: readonly AccentSetting[] = ['mono', 'blue', 'violet', 'green', 'amber', 'rose'];

export type TerminalPalette = 'muted' | 'standard' | 'mono';

/** Terminals (Settings › Terminal): one font, size and palette. The palette also colours code in a review's diff (renderer/lib/code-colours.ts). */
export interface TerminalSettings {
  fontFamily: string;
  fontSize: number;
  /** The colours of program output and code. The background is the glass in the space's colour (renderer/lib/term-look.ts). */
  palette: TerminalPalette;
  /** Run shells inside Mozel's own tmux server so they survive an app restart. */
  persistSessions: boolean;
  /**
   * Where a new terminal starts: 'home', 'project' (the front project, else home), or an absolute folder path. A terminal
   * opened from a project ("Terminal here") always starts in that project.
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

/** Fixed terminal values that are not settings. */
export const TERMINAL_FIXED = { lineHeight: 1.25, cursorStyle: 'bar', cursorBlink: true, scrollback: 5000, copyOnSelect: false } as const;

/**
 * How the chrome was left, kept by main because the chrome page's storage is in memory and lost at quit. `sidebar`:
 * full, folded to the icon rail, or hidden.
 */
export interface ShellLayout {
  sidebar: 'full' | 'rail' | 'hidden';
  /** Points, SIDEBAR_MIN to SIDEBAR_MAX. */
  sidebarWidth: number;
  /** The sidebar's bookmarks card is unfolded. */
  bookmarksOpen: boolean;
  /** Every favorite shows. Folded (the default), the tiles keep to two rows and the last tile stands for the rest. */
  favoritesOpen: boolean;
  /** The width of a page's conversation panel in points (shared/page-chat.ts `PAGE_CHAT_WIDTH`). */
  pageChatWidth: number;
  /**
   * The right sidebar with the projects (the same in every space): shown or hidden, and its width (SIDEBAR_MIN to
   * SIDEBAR_MAX). It belongs to the window, not a space, as do its folded sections (`projectFolds`, the hosts' and the
   * cube's).
   */
  projects: 'full' | 'hidden';
  projectsWidth: number;
  projectFolds: SectionName[];
  /**
   * The Git panel's width in points (a task's review drawer, opened by the branch chip), as its left edge was dragged
   * (REVIEW_WIDTH). Null until dragged: the drawer's default width for the window.
   */
  reviewWidth: number | null;
  /**
   * Focus mode: the window's top row (the bar with the address) is away and the stage rises to the window's top; the
   * row comes back while the pointer is at the window's top edge (main/top-reveal.ts).
   */
  focusMode: boolean;
}
/** The storable Git panel width; the window narrows it further so the stage keeps REVIEW_STAGE_KEEP. */
export const REVIEW_WIDTH = { min: 320, max: 1400 } as const;
export const REVIEW_STAGE_KEEP = 360;
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 280;

export interface Settings {
  /** Not a preference: the renderer reports it (`shell:set`) and gets it back at start. */
  shell: ShellLayout;
  searchTemplate: string;
  theme: ThemeSetting;
  accent: AccentSetting;
  /** The chrome's main colour ('#rrggbb'); null for the built-in palettes (Midnight, Sunny). */
  colour: string | null;
  /** Hosts that get a forced dark stylesheet. */
  darkSites: string[];
  /** System-wide shortcut that brings Mozel forward with the palette open; null when off. */
  summonShortcut: string | null;
  /** The system-wide key for the floating field over any app (main/float.ts); null for none. */
  floatShortcut: string | null;
  /** The system-wide key that captures the front window and opens the floating field with it; null for none. */
  windowShotShortcut: string | null;
  /** Scripts with their own key, run beside the front conversation in its project (main/menu.ts). */
  scriptKeys: ScriptKey[];
  /** Where boards (and older notes) are kept; null for the app's own notes folder. */
  notesDir: string | null;
  /** Links from other apps: a small window first, or straight into a tab. */
  externalLinks: 'little' | 'tab';
  /** Which key sends a message: Return (⇧Return for a new line), or ⌘Return (Return for a new line). */
  agentSendKey: 'return' | 'command-return';
  /** The review shows diffs side by side (else in one column). */
  reviewSplit: boolean;
  /** The review hides whitespace-only changes. */
  reviewIgnoreSpace: boolean;
  /**
   * Small requests sent to a conversation's own agent with the lightest model it lists (one switch for all three): a
   * task's name after its first turn (main/task-names.ts), a heading and sentence per turn for the score
   * (main/score-notes.ts), and a guess at the user's next message (Claude Code's own small request after a turn). Off:
   * nothing is asked; a task is named by the user's first line and the score uses the user's words.
   */
  lightModel: boolean;
  /** Legacy: who answered page questions (a Mozel preset and a model). Read once from an older file into `mozelAi.uses.page`; otherwise unused. */
  pageChat: PageChatSetting;
  /**
   * The AI Mozel itself asks (shared/mozel-ai.ts): a host's provider and model as the default, and a separate choice for
   * each use that differs (page questions, helpers, one-shot asks).
   */
  mozelAi: MozelAiSettings;
  /**
   * Conversations go through T3 Code: T3's projects and threads appear in the sidebar, open in Mozel's conversation view
   * and stay in sync with T3's own clients. T3 keeps the agents' settings.
   */
  t3: boolean;
  /** Conversations may also go through Orca: its repositories and chats appear as projects and rows, opened in Mozel's conversation view. */
  orca: boolean;
  /** The Mac does not sleep while an agent is working. */
  agentsAwake: boolean;
  /**
   * The local speech-to-text program as a command line (shared/voice.ts); '' for none, which disables dictation. The
   * audio file's path replaces `{file}`, or is appended.
   */
  dictation: string;
  /** The user's own scripts for projects (shared/tasks.ts `OwnScript`). */
  ownScripts: OwnScript[];
  /** Each project's own variables (shared/project-env.ts), stored here by folder, never in the project. */
  projectEnv: ProjectEnv[];
  /** What each project's trays on the left keep (shared/trays.ts); older pages go to History › Archived. */
  trayKeep: TrayKeep[];
  /** The door is open: a local-only entry for Mozel's tools for agents (shared/door.ts). Closed unless the user opens it. */
  door: boolean;
  /**
   * Mozel's tools for the agents T3 Code and Orca run: their bridge (main/mozel-bridge.ts) comes through the door, which
   * opens when this is turned on. An agent drives only the tabs the user lent to its conversation. Off by default.
   */
  t3Browser: boolean;
  /** Updates: whether to check automatically (shared/updates.ts). */
  updates: UpdateSettings;
  terminal: TerminalSettings;
  /** null: the system Downloads folder. */
  downloadsDir: string | null;
  askWhereToSave: boolean;
  /** Hours a web tab may stay untouched before it is archived; 0 for never. */
  archiveAfterHours: number;
  /** Days after which a settled task's worktree is removed, when nothing in it would be lost (0: kept). */
  clearSettledAfterDays: number;
  /** Where tasks' worktrees are created (null: Mozel's own folder). */
  worktreeDir: string | null;
  /** Every folder worktrees were created in (kept by main). A worktree is only ever removed from one of these. */
  worktreeDirsUsed: string[];
  notifications: NotificationSettings;
  /** restore: everything as left; fresh: archive the open web tabs at start. */
  startup: 'restore' | 'fresh';
  /** Host to zoom percent, remembered when the user zooms a page. */
  siteZoom: Record<string, number>;
  /** Chrome UI zoom in percent (90 to 150). */
  uiScale: number;
  /** The chrome's glass: how much of the desktop shows through (shared/material.ts). */
  material: MaterialSettings;
  /** Cancel requests to known tracking and advertising hosts. */
  blockTrackers: boolean;
  /** A video playing with sound moves into its own window when its tab is left, and returns with the tab. */
  autoPip: boolean;
  /** Chrome Web Store extensions are checked for newer versions once a day (their ids go to Google's update service). */
  extensionUpdates: boolean;
  /** User key bindings: the full list for each command that differs from its default (shared/commands.ts). */
  shortcuts: Record<string, string[]>;
}

export interface PermissionDecision {
  origin: string;
  permission: string;
  allowed: boolean;
}

/** A remembered answer about links only another app can open, for one origin and one scheme. */
export interface ExternalDecision {
  origin: string;
  scheme: string;
  allowed: boolean;
}

export interface MozelBridge {
  invoke<K extends InvokeChannel>(channel: K, ...args: InvokeArgs<K>): Promise<InvokeResponse<K>>;
  on<K extends EventChannel>(channel: K, listener: (payload: EventPayloads[K]) => void): () => void;
  /** What main knew when the page was created, so its first paint is right. */
  boot: { scheme: SchemeChoice | null; shell: ShellLayout | null };
  /** The absolute path of a dropped File (Electron's webUtils); '' when unavailable. */
  pathForFile(file: File): string;
  /** A File dropped on a project's icons becomes its picture. The preload asks Electron for its path (a File the page made has none). */
  dropProjectIcon(groupId: string, file: File): Promise<PictureOutcome>;
}

export interface NotificationSettings {
  /** A macOS notification when an agent session finishes while out of view. */
  agentDone: boolean;
  /** A strip under the page when a session needs the user, to answer without leaving the page. */
  replyBar: boolean;
  /** A conversation's agent asks something (an approval, a question, a secret) while out of view. */
  agentAsks: boolean;
  /** A conversation's turn stopped on an error while out of view. */
  agentFailed: boolean;
  /** The notification sound: the system default, a named macOS sound, or none. */
  sound: NotificationSound;
}

/** The allowed notification sounds (macOS's own, by the names its Sound settings use). */
export const NOTIFICATION_SOUNDS = ['default', 'none', 'Glass', 'Ping', 'Pop', 'Purr', 'Submarine', 'Tink', 'Hero', 'Funk', 'Bottle', 'Frog', 'Morse', 'Blow', 'Basso', 'Sosumi'] as const;
type NotificationSound = (typeof NOTIFICATION_SOUNDS)[number];

// Only what needs the user is told by default (an approval, a question, a plan, a stop); a finished turn is told when
// the user turns it on.
export const DEFAULT_NOTIFICATIONS: NotificationSettings = { agentDone: false, replyBar: true, agentAsks: true, agentFailed: true, sound: 'default' };
/**
 * Fixed notification behaviour, not settings: a terminal's bell out of view notifies, the Dock icon shows the waiting
 * count, and the reply strip stays ten seconds.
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

type ReaderRun = { text: string; href?: string; b?: boolean; i?: boolean; code?: boolean };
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

interface TabPreview {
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
 * A project in the right sidebar's Archived: removed from the list, with nothing closed or deleted (its folder, tabs,
 * conversations and files stay). Mozel keeps this for projects no host archives itself (Orca, a Mozel-only folder);
 * T3's archived projects are T3's (`AgentHost.archivedProjects`).
 */
export interface ArchivedProject {
  root: string;
  name: string;
  archivedAt: number;
  /** The right sidebar section it is archived in: a host id, or null for Mozel's own; absent (older marks) for every section. */
  hostId?: string | null;
}

/** What the right sidebar's Archived holds, computed by main from Mozel's marks and the hosts' lists. */
export interface ArchiveArea {
  /**
   * Projects out of the list: archived (in Mozel or in their host), or `away` (a host's project whose folder was removed,
   * dissolved or closed); Unarchive gives it its folder back.
   */
  projects: Array<{ root: string; name: string; hostId: string | null; at: number; away: boolean; all?: boolean }>;
  /** The hosts' archived conversations by project (root), newest first. */
  threads: Array<{ threadId: string; title: string; root: string; at: number; hostId: string }>;
  /** Roots of the host-less folders retired by the one-time tidy; not shown on the left. */
  retired?: string[];
}

/** A quick chat archived like a page (History › Archived): settled, and restorable. */
export interface ArchivedChat {
  threadId: string;
  taskId: string;
  title: string;
  /** Its last message, as one line. */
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
  /** Chromium's id once loaded; null when disabled or failed. */
  id: string | null;
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  /** A data: URL of the action or extension icon, read from disk by main. */
  icon: string | null;
  hasPopup: boolean;
  /** It has a toolbar button (an action in its manifest), with or without a popup. */
  hasAction: boolean;
  /** Its button's current badge text (a few characters; '' for none). */
  badge: string;
  title: string;
  /** Comma-separated API permissions and host patterns from the manifest. */
  permissions: string;
  hostPermissions: string;
  error: string | null;
  /** Its Chrome Web Store id when installed from there; null for a folder the user picked. */
  storeId: string | null;
  /**
   * Brought over from another browser: that browser's name and the extension's id there; `copied` when Mozel holds a
   * copy of the folder that browser installed (else its unpacked folder is used in place). Null otherwise.
   */
  brought: { browser: string; id: string; copied: boolean } | null;
  /** What it can do, as text (shared/webstore.ts), and the Chrome APIs it asks for that Mozel lacks. */
  can: string[];
  missing: string[];
  /** A newer version held back because it asks for more permissions, and which. */
  update: { version: string; more: string[] } | null;
}

/** An extension installed in another browser's profile on this Mac (main/browser-extensions.ts). */
export interface BrowserExtension {
  /** Its id in that browser (the same as in the Chrome Web Store for one from there). */
  id: string;
  name: string;
  /** A data: URL of its icon, read from its folder there. */
  icon: string | null;
  version: string;
  /**
   * How Mozel can add it: from the Chrome Web Store (`store`), as a copy of the folder that browser installed (`copy`),
   * or from the unpacked folder that browser loaded, used in place (`folder`); null when it cannot (`why` says why).
   */
  way: 'store' | 'copy' | 'folder' | null;
  /** Enabled in that browser. */
  enabled: boolean;
  /** For a copy or a folder: where it comes from and what Mozel does with it, in words; null otherwise. */
  from: string | null;
  /** Why Mozel cannot add it; null when it can. */
  why: string | null;
}

/** The result of importing another browser's bookmarks (main/browser-import.ts). */
export interface BookmarkImportResult {
  imported: number;
  folders: number;
  /** Favorites added (from Arc). */
  favorites: number;
  /** Spaces created for it (from Arc), by name. */
  spaces: string[];
  /** The single folder, named after the browser, everything went into when a user folder already had one of its folder names. */
  into: string | null;
  /** How many imported entries got their site's icon. */
  icons: number;
}

export type UiCommand =
  /** The desk for a task without a project: a quick chat (the sidebar's menu of new things). */
  | 'new-quick-chat'
  /** New Project's sheet, from the palette. */
  | 'new-project'
  /** The desk, opened (not toggled), from the sidebar's menu of new things. */
  | 'new-task'
  /** The desk where a project is chosen and its agent started (⌘T's Agent tile). */
  | 'new-agent'
  /** A new bookmark folder in the bookmarks section (from its rule's menu). */
  | 'new-bookmark-folder'
  | 'toggle-sidebar'
  /** Focus mode on or off (View › Focus Mode, the palette). */
  | 'toggle-focus-mode'
  /** The right sidebar, with the projects. */
  | 'toggle-projects'
  /** A sidebar shown or hidden as an agent asked and the user allowed; nothing happens if it is already so. */
  | 'show-sidebar'
  | 'hide-sidebar'
  | 'show-projects'
  | 'hide-projects'
  | 'toggle-agents'
  | 'toggle-wall'
  /** The front project's score opens, or folds into its row. */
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
  /** In a terminal: a command described in words (shared/term-command.ts). */
  | 'ask-command'
  /** ⌘J: the reply strip for the next session that needs the user. */
  | 'reply-next'
  /** ⇧⌘J: the same strip expanded into the sheet with the whole answer (or that sheet folded again). */
  | 'reply-read'
  /** Starts dictation into the front conversation, or ends it and transcribes (shared/voice.ts). */
  | 'dictate'
  /** The front conversation: allow or deny its request, go to the previous or next turn, open its model menu. */
  | 'agent-allow'
  | 'agent-deny'
  | 'agent-turn-back'
  | 'agent-turn-on'
  | 'agent-model'
  /** Window › Downloads: unfolds the downloads list at the foot of the sidebar. */
  | 'show-downloads'
  /**
   * An item was requested outside the chrome's own controls (main's `item:activate`, a notification). A page covering the
   * stage (Settings, the Wall, the desk) steps aside, also when that item was already in front behind the
   * page and so nothing in the snapshot changed.
   */
  | 'show-stage';

/** The Settings pages the menu bar can open (a named heading of the page is scrolled into view). */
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
  | 'toggle-focus-mode'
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
  | 'new-project';

export type PaletteAction =
  | { kind: 'url'; url: string }
  | { kind: 'search'; query: string }
  | { kind: 'copy'; text: string }
  | { kind: 'item'; itemId: string }
  | { kind: 'split'; splitId: string }
  | { kind: 'bookmark'; bookmarkId: string }
  /** A favorite that is a split or a folder: shown if open, re-created if not. */
  | { kind: 'favorite'; favoriteId: string }
  | { kind: 'reopen'; itemId: string }
  /** A message in an agent conversation: its tab comes to the front with Find on the words. */
  | { kind: 'said'; itemId: string; entry: string; query: string }
  /** A message in a settled conversation: picking it brings the conversation back among the tabs, at that message. */
  | { kind: 'settled'; threadId: string; entry: string; query: string }
  /** A message in a T3 Code thread (T3's own search): the thread comes to the front, unsettled if needed, with Find on the words. */
  | { kind: 't3-said'; threadId: string; query: string }
  /** A user script for a conversation's project, run in a terminal beside it. */
  | { kind: 'script'; itemId: string; scriptId: string }
  /** A new quick chat started with these words as its first message (⌘T's "Ask in a new Quick Chat"). */
  | { kind: 'ask'; words: string }
  | { kind: 'command'; command: PaletteCommand };

type PaletteIcon = 'globe' | 'search' | 'terminal' | 'code' | 'bot' | 'history' | 'command' | 'star' | 'bookmark' | 'layout' | 'calc' | 'suggest' | 'board' | 'chat' | 'task';

export interface PaletteAnswer {
  results: PaletteResult[];
  /** Inline completion for the typed text (a host from history or favorites), or null. */
  completion: string | null;
  /** Whether main will answer `palette:suggest` for this query (words, suggestions on). */
  suggestable: boolean;
  /** Where the suggestions are inserted when they arrive: after the new things and the open items. */
  suggestAt: number;
}

export interface PaletteResult {
  id: string;
  title: string;
  subtitle: string;
  icon: PaletteIcon;
  action: PaletteAction;
  /** One tile of the empty field's row of new things, labelled with this one word. */
  tile?: string;
  /** The site's icon (a data address), drawn instead of the kind's sign when one is known. */
  favicon?: string;
}

// ---------------------------------------------------------------------------
// Invoke channels: renderer -> main (request schema + response type)
// ---------------------------------------------------------------------------

/**
 * What an id looks like (Mozel makes UUIDs). The three names that exist on every object are not valid ids: as a key of
 * a plain object, `__proto__` would replace its prototype.
 */
export const ID_PATTERN = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z0-9_-]+$/;
const id = v.string({ min: 1, max: 64, pattern: ID_PATTERN });
/** Move Up and Move Down in a row's menu: which the row's position allows; the answer names `token`. */
const orderMenu = v.object({ token: v.string({ min: 1, max: 64, pattern: ID_PATTERN }), up: v.boolean(), down: v.boolean(), keys: v.optional(v.boolean()) });
/** The colours and font a Mermaid diagram is drawn with (main/diagrams.ts `DIAGRAM_VARS`), as the page reads them. */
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
 * What of a conversation is saved as a file (shared/chat-save.ts): either named by where main finds it (an image the
 * user sent, a folder or web image, a call's change or plan), or given whole and capped (a code block, a diagram's
 * source, a table's cells). Never a path to write to: main's save dialog decides that.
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
const hexColour = v.string({ min: 7, max: 7, pattern: /^#[0-9a-fA-F]{6}$/ });
const dimension = v.number({ min: 0, max: 32768 });
/**
 * A position in the window. It may be left of or above the window while something slides the content aside (the right
 * sidebar's peek moves the stage left by its width), so unlike a size it is bounded both ways.
 */
const position = v.number({ min: -32768, max: 32768 });
/** One choice of Mozel's own AI (shared/mozel-ai.ts): a host's provider instance, model and effort; null for a use means "same as default". */
const aiChoiceSchema = v.object({ hostId: v.enum(HOST_IDS), instanceId: v.string({ min: 1, max: 120 }), model: v.nullable(v.string({ min: 1, max: 120 })), effort: v.nullable(v.string({ min: 1, max: 120 })) });
const aiUsesSchema = v.object(Object.fromEntries(AI_USES.map((use) => [use, v.optional(v.nullable(aiChoiceSchema))])) as Record<AiUse, Schema<Infer<typeof aiChoiceSchema> | null | undefined>>);

/** A sign's colour (shared/mark-colour.ts): a team hue's name or a hex colour. */
const markColourValue = v.string({ min: 4, max: 7, pattern: /^(?:team-[0-7]|#[0-9a-fA-F]{6})$/ });

export const invokeSchemas = {
  'state:get': v.void(),
  'app:info': v.void(),
  'settings:get': v.void(),
  // What a page may change. A change naming a key not listed here is refused whole; src/main/settings-import.ts takes
  // its keys from the same schema.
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
    blockTrackers: v.optional(v.boolean()),
    autoPip: v.optional(v.boolean()),
    extensionUpdates: v.optional(v.boolean()),
    // Every override at once, as a list because the schema has no maps; the store reads it as data.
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
  // A space's disc: a built-in icon, its own glyph, or neither (its letter). With both, the icon wins.
  'space:icon': v.object({ spaceId: id, icon: v.nullable(v.enum(SPACE_ICON_IDS)), glyph: v.nullable(v.string({ max: GLYPH_MAX })) }),
  // A project's icon, named by one of its tab folders; main finds the project's folder on disk itself. A built-in icon,
  // a glyph, or neither (the cube). A picture comes only through main's own dialog (`upload`) or a file dropped on the
  // picker, whose path the preload gets from Electron (`drop`, never through `invoke`, so the page cannot name a path).
  'project-icon:list': v.void(),
  'project-icon:set': v.object({ groupId: id, icon: v.nullable(v.enum(SPACE_ICON_IDS)), glyph: v.nullable(v.string({ max: GLYPH_MAX })) }),
  'project-icon:upload': v.object({ groupId: id }),
  'project-icon:drop': v.object({ groupId: id, path: v.string({ min: 1, max: 4096 }) }),
  // The colour of a project's mark (named by one of its tab folders) or a folder's sign: a team hue (`team-0` to
  // `team-7`), a custom colour (`#rrggbb`), or none.
  'project-icon:colour': v.object({ groupId: id, colour: v.nullable(markColourValue) }),
  'group:colour': v.object({ groupId: id, colour: v.nullable(markColourValue) }),
  'space:lens': v.object({ spaceId: id, lens: v.nullable(v.object({ kind: v.literal('project'), groupId: id })) }),
  'space:order': v.object({ spaceId: id, order: v.enum(LIST_ORDERS) }),
  // A section of the space's list folded or unfolded (by pressing its sign).
  'space:fold': v.object({ spaceId: id, section: v.enum(SECTION_NAMES), folded: v.boolean() }),
  // The sidebar's menu of new things: a right-click on its background, its list or a rule (that section's items first),
  // or a press on the + under the list.
  'sidebar:menu': v.object({ x: v.number(), y: v.number(), section: v.nullable(v.enum(SECTION_NAMES)) }),
  // The lens row's clear button: closes the ordinary pages the list shows (main closes only those that are), and brings them back.
  'pages:close-ordinary': v.object({ spaceId: id, itemIds: v.array(id, { max: 2000 }) }),
  'pages:bring-back': v.object({ closeId: id }),
  'space:colours': v.object({
    spaceId: id,
    colour: v.optional(v.nullable(hexColour)),
    accent: v.optional(v.nullable(v.enum(['mono', 'blue', 'violet', 'green', 'amber', 'rose']))),
  }),
  // While the Shortcuts page records a key, the menu bar must not react to it.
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
    focusMode: v.optional(v.boolean()),
  }),
  /** Focus mode: the chrome page holds the top row out for a reason of its own (the find bar is open in it), or lets it go. */
  'shell:top-hold': v.object({ reason: v.string({ min: 1, max: 64 }), on: v.boolean() }),
  'space:remove': v.object({ spaceId: id }),
  // The window's own buttons (macOS): hidden with the sidebar, shown with it.
  'window:buttons': v.object({ visible: v.boolean() }),
  // The current pointer position relative to the asking window (for a sheet that opened with the pointer over a page).

  'item:open-url': v.object({
    input: v.string({ max: 8192 }),
    itemId: v.optional(id),
    background: v.optional(v.boolean()),
  }),
  'item:create': v.object({
    kind: v.enum(['web', 'terminal']),
    // A project's folder: the new tab belongs to that project (a terminal at its root).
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
  // The right sidebar's pinned rows: a project's folder, a conversation, or a project page (`groupId` with `page`) put at
  // `toIndex` (the end when absent; existing entries shift). Also: move an entry, remove it,
  // open it in the front space, or show its menu.
  'pinboard:add': v.object({ itemId: v.optional(id), groupId: v.optional(id), page: v.optional(v.enum(['home', 'changes', 'automations', 'setup', 'team', 'wiki', 'evals', 'board', 'settings'])), toIndex: v.optional(v.number({ int: true, min: 0, max: 1000 })), hostId: v.optional(v.enum(HOST_IDS)) }),
  'pinboard:move': v.object({ id, toIndex: v.number({ int: true, min: 0, max: 1000 }) }),
  'pinboard:remove': v.object({ id }),
  'pinboard:open': v.object({ id }),
  'pinboard:context-menu': v.object({ id }),
  'item:move': v.object({ itemId: id, toIndex: v.number({ int: true, min: 0, max: 10000 }) }),
  'item:rename': v.object({ itemId: id, title: v.string({ max: 200 }) }),
  'item:context-menu': v.object({ itemId: id, order: v.optional(orderMenu) }),
  'item:move-to-space': v.object({ itemId: id, spaceId: id }),
  'item:reopen-closed': v.void(),
  'item:mute': v.object({ itemId: id, muted: v.boolean() }),

  // `itemId`: the open tab placed there, which belongs to the favorite from then on (shared/home.ts).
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
  /** A drop in one step: the bookmark into `folder` (null: top level), before `beforeId` (null: at that folder's end). */
  'bookmark:place': v.object({ id, folder: v.nullable(v.string({ max: 320 })), beforeId: v.nullable(id) }),
  /** A folder drop in one step: nested in `into` (null: top level), before `beforeId` (null: at the end of `into`). */
  'bookmark:folder-place': v.object({ folder: v.string({ min: 1, max: 320 }), into: v.nullable(v.string({ max: 320 })), beforeId: v.nullable(id) }),
  /** Moves a bookmark to another space. */
  'bookmark:space': v.object({ id, spaceId: id }),
  /** Moves a bookmark folder of the open space, with everything in it, to another space. */
  'bookmark:folder-space': v.object({ folder: v.string({ min: 1, max: 320 }), spaceId: id }),
  'bookmark:context-menu': v.object({ id, x: v.number(), y: v.number() }),
  'bookmark:folder-toggle': v.object({ folder: v.string({ min: 1, max: 320 }) }),
  'bookmark:folder-menu': v.object({ folder: v.string({ min: 1, max: 320 }), x: v.number(), y: v.number() }),
  'bookmark:folder-rename': v.object({ folder: v.string({ min: 1, max: 320 }), name: v.string({ min: 1, max: 64 }) }),
  /** Nests a folder inside another (null: top level). */
  'bookmark:folder-move': v.object({ folder: v.string({ min: 1, max: 320 }), into: v.nullable(v.string({ max: 320 })) }),
  /** Removes the folder and every bookmark in it and in its subfolders. */
  'bookmark:folder-remove': v.object({ folder: v.string({ min: 1, max: 320 }) }),
  /** Opens a bookmark folder as a folder of tabs; with `move`, its bookmarks leave the library. */
  'bookmark:folder-open': v.object({ folder: v.string({ min: 1, max: 320 }), move: v.optional(v.boolean()) }),
  // `hostId`: the host section whose head was pressed; absent for Mozel's own section (or a tab folder). `ordinary`: a
  // folder with a root drawn on the left (no linked host knows it), offered the plain folder menu.
  'group:context-menu': v.object({ groupId: id, x: v.number(), y: v.number(), hostId: v.optional(v.enum(HOST_IDS)), ordinary: v.optional(v.boolean()), order: v.optional(orderMenu) }),
  // The right sidebar's manual order (shared/right-order.ts): every place's list, a place's whole new list (one change),
  // and Move Up and Move Down for rows without a menu of their own (a bot's, a team's).
  'right-order:list': v.void(),
  'right-order:set': v.object({ key: v.string({ min: 1, max: ORDER_KEY_MAX }), ids: v.array(v.string({ min: 1, max: ORDER_ID_MAX }), { max: ORDER_IDS_MAX }) }),
  'order:menu': v.object({ x: v.number(), y: v.number(), order: orderMenu }),
  'space:context-menu': v.object({ spaceId: id, x: v.number(), y: v.number() }),
  /** The spaces' + button: New Space and New Private Space. */
  'space:add-menu': v.object({ x: v.number(), y: v.number() }),
  'pane:context-menu': v.object({ itemId: id, pane: v.number({ int: true, min: 0, max: 7 }), x: v.number(), y: v.number() }),
  /** ⌥-click on any chevron opens or closes every folder and split of the active space. */
  'sidebar:collapse-all': v.object({ collapsed: v.boolean() }),
  /** Pause media in one tab, or in every audible tab when `itemId` is null. */
  /** The now-playing strip: its current content, and a command for the tab it names. */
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
  /** Saves everything (spaces, tabs, splits, folders, bookmarks, favorites, settings) to one JSON file. */
  'data:export': v.void(),
  /** Replaces everything from such a file (asks first, then relaunches). */
  'data:import': v.void(),
  /** The site button of a page's bar: what is known about the site and its three actions, as a menu. */
  'site:menu': v.object({ itemId: id, x: v.number(), y: v.number() }),

  'layout:set': v.object({
    kind: v.enum(['single', 'columns', 'rows', 'triple', 'grid']),
    itemIds: v.optional(v.array(id, { max: 8 })),
    ratio: v.optional(v.number({ min: 0.2, max: 0.8 })),
  }),
  'layout:ratio': v.object({ splitId: v.string({ min: 1, max: 64 }), ratio: v.number({ min: 0, max: 1 }) }),
  'layout:assign': v.object({ pane: v.number({ int: true, min: 0, max: 7 }), itemId: id }),
  'layout:remove-pane': v.object({ pane: v.number({ int: true, min: 0, max: 7 }) }),
  'layout:swap': v.object({ pane: v.number({ int: true, min: 0, max: 7 }), withPane: v.number({ int: true, min: 0, max: 7 }) }),
  /** Moves a pane to an edge of another. */
  'layout:move-pane': v.object({ pane: v.number({ int: true, min: 0, max: 7 }), toPane: v.number({ int: true, min: 0, max: 7 }), zone: v.enum(['left', 'right', 'top', 'bottom']) }),
  'layout:drag': v.object({ active: v.boolean() }),
  /** Before the stage animates: capture its pages as images, hide the pages, then show them again. */
  'layout:pictures': v.object({ itemIds: v.optional(v.array(id, { max: MAX_PANES })) }),
  'layout:picture-hide': v.object({ itemIds: v.array(id, { max: MAX_PANES }) }),
  'layout:picture-show': v.void(),
  'layout:insert': v.object({
    pane: v.number({ int: true, min: 0, max: 7 }),
    itemId: id,
    zone: v.enum(['left', 'right', 'top', 'bottom', 'auto']),
  }),
  /** Re-tiles the split's panes into equal tiles. */
  'split:tidy': v.object({ splitId: id }),
  /** Arranges the split's panes by a pattern (shared/layout.ts); a `main` pattern gives the front pane the larger share. */
  'split:arrange': v.object({ splitId: id, pattern: v.enum([...ARRANGE_PATTERNS]) }),
  'layout:divider-menu': v.object({ splitId: v.string({ min: 1, max: 64 }), x: v.number(), y: v.number() }),
  'agent:pick-cwd': v.void(),
  'ext:list': v.void(),
  'ext:pick': v.void(),
  'ext:add': v.object({ path: v.string({ min: 1, max: 4096 }) }),
  'ext:remove': v.object({ path: v.string({ min: 1, max: 4096 }) }),
  'ext:enable': v.object({ path: v.string({ min: 1, max: 4096 }), enabled: v.boolean() }),
  // A Chrome Web Store extension by its store id: fetched, verified, shown to the user, added on a yes. `itemId`: the tab whose page offered it.
  'ext:store-install': v.object({ id: v.string({ min: 32, max: 32, pattern: /^[a-p]{32}$/ }), itemId: v.optional(id) }),
  // An extension of another browser that did not come from the Chrome Web Store, by the browser's name from
  // `import:browsers` and the extension's id there; never a path: main finds its folder itself, copies it or uses it in
  // place, and adds it after the user's yes.
  'ext:bring': v.object({ browser: v.string({ min: 1, max: 64 }), id: v.string({ min: 32, max: 32, pattern: /^[a-p]{32}$/ }) }),
  'ext:update': v.void(),
  'ext:accept-update': v.object({ path: v.string({ min: 1, max: 4096 }) }),
  'downloads:pick-dir': v.void(),
  'history:clear-range': v.object({ sinceMs: v.number({ min: 0 }) }),
  'space:move': v.object({ spaceId: id, toIndex: v.number({ int: true, min: 0, max: 100 }) }),
  'nav:pip': v.object({ itemId: id }),
  'nav:open-external': v.object({ itemId: id }),
  'archive:list': v.void(),
  'archive:chats': v.void(),
  // The right sidebar's Archived: archive a project's folder (nothing is closed), restore it, and list what the area
  // holds. Each acts in one section: a host's (`hostId`) or Mozel's own (null); `all` is an older mark that applies to
  // every section.
  'project:archive': v.object({ groupId: id, hostId: v.optional(v.nullable(v.enum(HOST_IDS))) }),
  'project:unarchive': v.object({ root: v.string({ min: 1, max: 4096 }), hostId: v.optional(v.nullable(v.enum(HOST_IDS))), all: v.optional(v.boolean()) }),
  'project:delete': v.object({ root: v.string({ min: 1, max: 4096 }), hostId: v.optional(v.nullable(v.enum(HOST_IDS))), all: v.optional(v.boolean()) }),
  'archive:area': v.void(),
  'archive:thread-unarchive': v.object({ threadId: id }),
  'archive:thread-delete': v.object({ threadId: id }),
  'archive:restore': v.object({ id: id }),
  'archive:remove': v.object({ id: v.nullable(id) }),
  // The selection is sent along (a terminal in its own window is quoted from there, not from the main window's copy).
  'term:context-menu': v.object({ itemId: id, paneId: v.optional(id), hasSelection: v.boolean(), selection: v.optional(v.string({ max: 200000 })) }),
  // A command described in words (shared/term-command.ts): proposed by an agent's lightest model, never run by Mozel.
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
  /** The browsers found on this Mac (from their profile files, never started), for Settings' import. */
  'import:browsers': v.void(),
  /** The extensions installed in a browser found on this Mac, by the browser's name from `import:browsers`. */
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
   * One sidebar drop, applied atomically: the member (a tab, a split or a folder) lands next to `anchor` (an item id;
   * null: end of the list), joins `groupId` (null: top level), and takes the pinned state of where it landed. A tab leaves
   * its split; folders cannot nest.
   */
  'list:drop': v.object({
    kind: v.enum(['item', 'split', 'group']),
    id,
    anchor: v.nullable(id),
    after: v.boolean(),
    groupId: v.nullable(id),
    pinned: v.boolean(),
    // The space of the list the drop landed in (the right sidebar draws every space's projects): a tab from another space
    // moves there first. Absent: the member's own space.
    spaceId: v.optional(id),
  }),
  /** Saves the folder's web tabs (and splits) as a bookmark folder of the same name. With `move`, the saved tabs close. */
  'group:bookmark': v.object({ groupId: id, move: v.optional(v.boolean()) }),
  /** Saves the folder as a favorite tile; it stays open and bound to the tile. */
  'group:favorite': v.object({ groupId: id }),
  'group:move-space': v.object({ groupId: id, spaceId: id }),
  'split:move-space': v.object({ splitId: id, spaceId: id }),
  'split:rename': v.object({ splitId: id, name: v.string({ min: 1, max: 64 }) }),
  'split:toggle': v.object({ splitId: id }),
  'split:activate': v.object({ splitId: id }),
  /** Appends an item as a new pane right of the last one. */
  'split:add': v.object({ splitId: id, itemId: id }),
  /** Takes an item out of its split (it stays open as a tab). */
  'split:remove-item': v.object({ itemId: id }),
  /** Moves the whole split to a list position. */
  'split:move': v.object({ splitId: id, toIndex: v.number({ int: true, min: 0, max: 5000 }) }),
  'split:dissolve': v.object({ splitId: id }),
  'split:close': v.object({ splitId: id }),
  'split:favorite': v.object({ splitId: id }),
  'split:bookmark': v.object({ splitId: id, folder: v.optional(v.nullable(v.string({ max: 320 }))), beforeId: v.optional(id), move: v.optional(v.boolean()) }),
  'split:pin': v.object({ splitId: id, pinned: v.boolean() }),
  /** Moves every web pane of the split into its own window (and back). */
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
  /** `anchor`: the pressed button, by the chrome page's name for it; the confirmation for the copy appears beside it. */
  'pw:copy': v.object({ id, what: v.enum(['username', 'password']), anchor: v.optional(askToken) }),
  'pw:generate': v.void(),
  'pw:menu': v.object({ itemId: id, x: v.number(), y: v.number() }),
  // The Agent button of a page's bar opens the send picker under the button, offering what can go to a conversation of
  // the page's space. Main reads the page and its conversations from the item. `x`, `y`: the button's lower right
  // corner; `keys`: opened by a key.
  'page:agent-menu': v.object({ itemId: id, x: v.number(), y: v.number(), keys: v.optional(v.boolean()) }),
  // The agents' hues in the window (renderer/lib/team-hue.ts), sent by the chrome when they change. The send picker,
  // a separate page, draws each conversation's dot in its lead's hue. Kept per window.
  'agent:tones': v.object({ tones: v.array(v.object({ threadId: id, tone: v.number({ int: true, min: 0, max: 7 }) }), { max: 512 }) }),
  // The send picker for a board, under its pane bar's button: sends its outline to a conversation.
  'board:send-menu': v.object({ itemId: id, x: v.number(), y: v.number(), keys: v.optional(v.boolean()) }),
  // The system share menu (macOS) for a page's address. Main reads the address from the item, never from the renderer.
  'page:share': v.object({ itemId: id, x: v.number(), y: v.number() }),
  /** The hosts where the user chose Never (no offer to save a login), and removing one. */
  'pw:never': v.void(),
  'pw:never-remove': v.object({ host: v.string({ min: 1, max: 253 }) }),
  'card:list': v.void(),
  /** A card entered in Settings. No security code: there is no field for one. */
  'card:save': v.object({ number: v.string({ min: 12, max: 30 }), name: v.string({ max: 80 }), expMonth: v.number({ int: true, min: 0, max: 12 }), expYear: v.number({ int: true, min: 0, max: 2099 }), nickname: v.optional(v.string({ max: 40 })) }),
  'card:remove': v.object({ id }),
  /** The full number, shown in Settings after the user authenticates (`anchor`: the button, as for pw:copy). */
  'card:reveal': v.object({ id, anchor: v.optional(askToken) }),
  // The fill view (main/fill-view.ts): only that view may send these.
  'fill:ready': v.void(),
  'fill:pick': v.object({ id: askToken, index: v.number({ int: true, min: 0, max: 20 }) }),
  'fill:close': v.object({ id: askToken }),
  'fill:manage': v.object({ id: askToken }),
  // The send picker (main/send-picker.ts): only that view may send these, and only what it was offered for its page.
  // Main checks the conversation and the action against the offer; no page is named here.
  'picker:ready': v.void(),
  // One conversation (`threadId`) or several at once (`threadIds`), each receiving the same thing.
  'picker:send': v.object({ id: askToken, threadId: v.optional(id), threadIds: v.optional(v.array(id, { max: 20 })), action: v.enum(['address', 'picture', 'point', 'selection', 'element', 'board']) }),
  'picker:start': v.object({ id: askToken }),
  'picker:chat': v.object({ id: askToken, keys: v.optional(v.boolean()) }),
  'picker:rows': v.object({ threadIds: v.array(v.string({ min: 1, max: 200 }), { max: 2000 }) }),
  'picker:close': v.object({ id: askToken }),
  // A page's own conversation (main/page-chat.ts): opens its panel (creating the conversation the first time) or closes
  // it. Main reads the page from the item; `keys`: opened by a key (the keyboard goes to the panel's field).
  'pagechat:open': v.object({ itemId: id, keys: v.optional(v.boolean()) }),
  'pagechat:close': v.object({ itemId: id }),
  /** Who answers page questions now (agent and model names), for the Settings row. */
  'pagechat:agent': v.void(),
  // A board's own conversation (main/board-chat.ts): opens its panel (creating the conversation the first time) or
  // closes it; `keys`: opened by a key (the keyboard goes to the panel's field).
  'boardchat:open': v.object({ itemId: id, keys: v.optional(v.boolean()) }),
  'boardchat:close': v.object({ itemId: id }),
  /** A turn's drawing landed on the board (components/board-ai.ts): recorded with the conversation. */
  'boardchat:drawn': v.object({ itemId: id, turnId: v.string({ min: 1, max: 128 }) }),
  /** `itemId` is an item id or a split id. */
  'group:add': v.object({ itemId: id, groupId: id }),
  /** A tab or split dropped on a project's tray that has no folder in that space yet: the folder is created, then filled. */
  'tray:add': v.object({ itemId: id, root: v.string({ min: 2, max: 4096, pattern: /^\// }), spaceId: id }),
  /** Folds or unfolds a tray's day folder (`YYYY-MM-DD`). */
  'tray:fold-day': v.object({ groupId: id, key: v.string({ min: 10, max: 10, pattern: /^\d{4}-\d{2}-\d{2}$/ }), folded: v.boolean() }),
  /** What a project's trays keep: the last `days` days and the newest `items` pages; null for no limit. */
  'tray:keep': v.object({ root: v.string({ min: 2, max: 4096, pattern: /^\// }), days: v.nullable(v.number({ int: true, min: 1, max: TRAY_KEEP_DAYS_MAX })), items: v.nullable(v.number({ int: true, min: 1, max: TRAY_KEEP_ITEMS_MAX })) }),
  'group:remove-item': v.object({ itemId: id }),
  'group:rename': v.object({ groupId: id, name: v.string({ min: 1, max: 64 }) }),
  // `hostId`: fold the project in that host's section only; absent: the folder itself (and every section without its own fold).
  'group:toggle': v.object({ groupId: id, hostId: v.optional(v.enum(HOST_IDS)) }),
  'group:ungroup': v.object({ groupId: id }),
  'group:close': v.object({ groupId: id }),
  'blocker:allow': v.object({ host: v.string({ min: 1, max: 253 }), allowed: v.boolean() }),
  'nav:capture': v.object({ itemId: id }),
  // A split holds up to MAX_PANES panes (8). These two accept as many, so the stage's report of every pane (⌘D adds
  // one) passes validation.
  'layout:panes': v.object({
    panes: v.array(v.object({ itemId: id, x: position, y: position, width: dimension, height: dimension }), { max: MAX_PANES }),
    /** Where a page alone on the stage stands: main shows the next lone page there before the stage is laid out again. */
    alone: v.optional(v.object({ x: position, y: position, width: dimension, height: dimension })),
  }),
  // A path ⌘-clicked in a terminal, opened with the system's app for it, relative to the session's folder.
  'term:open-path': v.object({ sessionId: id, path: v.string({ min: 1, max: 4096 }) }),
  'term:cwd': v.object({ sessionId: id, cwd: v.string({ max: 4096 }) }),

  'site:info': v.object({ itemId: id }),
  'site:dark': v.object({ host: v.string({ min: 1, max: 253 }), on: v.boolean() }),
  'board:new': v.void(),
  // The page's answer to `boards:keep`: how many boards could not be written.
  'boards:kept': v.object({ left: v.number({ int: true, min: 0, max: 100000 }) }),
  'little:info': v.object({ itemId: id }),
  'little:keep': v.object({ itemId: id }),
  // A conversation in its own window (main/conversation-window.ts), and what it hands to the main window (its review,
  // its harness, its agent's page), which comes to the front for it.
  'conversation:window': v.object({ itemId: id }),
  // A task's review, and a terminal, in their own windows. A terminal is moved there, and back.
  'review:window': v.object({ taskId: id }),
  'terminal:window': v.object({ itemId: id }),
  // Picks the folder new terminals start in (Settings › Terminal).
  'terminal:pick-dir': v.void(),
  'terminal:back': v.object({ itemId: id }),
  // What a review's own window hands to the main window, which comes to the front for it: a tab, a comment for a
  // conversation's field, a new task.
  'review:in-main': v.object({ what: v.enum(['tab', 'comment', 'new-task']), itemId: v.optional(id), text: v.optional(v.string({ max: 20000 })) }),
  // A project's open pull requests by anyone, those requesting the user's review first; and an agent review of one.
  'project:pulls': v.object({ folder: v.string({ min: 1, max: 4096 }), fresh: v.optional(v.boolean()) }),
  'project:review-pull': v.object({ folder: v.string({ min: 1, max: 4096 }), number: v.number({ int: true, min: 1, max: 100_000_000 }) }),
  // The iOS Simulator beside the conversation (shared/simulator.ts): its devices, a screenshot of one, and booting one.
  'simulator:devices': v.void(),
  // A project's evals (shared/evals.ts).
  'evals:cases': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  'evals:list': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  'evals:run': v.object({ folder: v.string({ min: 1, max: 4096 }), presetIds: v.array(v.string({ min: 1, max: 64 }), { max: 4 }), access: v.enum(['supervised', 'accept-edits', 'auto', 'full']) }),
  // Recordings of what an agent did in the tabs lent to it (main/recordings.ts).
  'recording:counts': v.object({ threadId: id }),
  'recording:step': v.object({ threadId: id, turnId: id, n: v.number({ int: true, min: 1, max: 1000 }) }),
  'recording:save': v.object({ threadId: id, turnId: id }),
  'simulator:frame': v.object({ udid: v.string({ min: 36, max: 36, pattern: SIM_UDID }) }),
  'simulator:boot': v.object({ udid: v.string({ min: 36, max: 36, pattern: SIM_UDID }) }),
  // A project's wiki (shared/wiki.ts): what is stored, regenerated on a press, and opening a file a section names.
  'project:wiki': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  'project:wiki-write': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // A question to a project's wiki, answered by its agent in read-only mode (shared/wiki.ts wikiAskPrompt).
  'project:wiki-ask': v.object({ folder: v.string({ min: 1, max: 4096 }), question: v.string({ min: 1, max: 2000 }) }),
  'project:open-file': v.object({ folder: v.string({ min: 1, max: 4096 }), path: v.string({ min: 1, max: 500 }) }),
  'conversation:in-main': v.object({ itemId: id, what: v.enum(['review', 'turn', 'harness', 'setup']), threadId: v.optional(v.string({ min: 1, max: 64 })), turnId: v.optional(v.nullable(v.string({ min: 1, max: 64 }))) }),
  'little:copy': v.object({ itemId: id }),
  'little:close': v.object({ itemId: id }),
  /** Development and tests: feed a link as if another app had opened it. */
  'external:open': v.object({ url: v.string({ min: 1, max: 8192 }) }),
  /** Registers Mozel for http/https (packaged app) and reports whether it is the default. */
  'app:default-browser': v.object({ set: v.boolean() }),
  'update:status': v.void(),
  'update:check': v.void(),
  'update:install': v.void(),
  /** Opens the crash log folder in Finder. */
  /** Opens the build's third-party notices (THIRD_PARTY_NOTICES.md) with the system's app for it. */
  'app:show-licences': v.void(),
  'app:perf': v.void(),
  /** The chrome page reports its own milestones. */
  'perf:mark': v.object({ name: v.enum(['first-render']) }),
  'notes:pick-dir': v.void(),
  // Shows the boards folder (and older notes) in Finder.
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
          'toggle-focus-mode',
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
  /** The palette box's height (its window takes the height: main/overlay.ts). */
  'palette:size': v.object({ height: v.number({ min: 0, max: 4000 }) }),
  'palette:show': v.object({ mode: v.enum(['new', 'current']), query: v.optional(v.string({ max: 2000 })) }),
  /** A sidebar peeks: its sheet's window comes out at the sidebar's width (main/sheet-window.ts), or folds back. */
  'sheet:show': v.object({ side: v.enum(['left', 'right']), width: v.number({ min: 1, max: 4000 }), instant: v.boolean() }),
  'sheet:hide': v.object({ side: v.enum(['left', 'right']), instant: v.boolean() }),
  /** The chrome page's store, whole or the parts that changed, as JSON, for its window's sheets (renderer/sheet.ts). */
  'sheet:mirror': v.object({ json: v.string({ max: 32_000_000 }), full: v.boolean() }),
  /** A sheet's page is ready for the chrome page's store. */
  'sheet:ready': v.void(),
  /** A sidebar action taken in a sheet, handed to the chrome page (its arguments as JSON). */
  'sheet:act': v.object({ name: v.string({ min: 1, max: 64, pattern: /^[A-Za-z]+$/ }), args: v.string({ max: 2_000_000 }) }),
  /** Something opened from a sheet (a menu, a question) keeps it out until it ends. */
  'sheet:hold': v.object({ reason: v.string({ min: 1, max: 200 }), on: v.boolean() }),
  /** A field of a sheet's page took the page's focus or lost it: typing in it keeps the sheet out. */
  'sheet:field': v.object({ focused: v.boolean() }),

  'nav:back': v.object({ itemId: id }),
  'nav:forward': v.object({ itemId: id }),
  'nav:reload': v.object({ itemId: id }),
  'nav:stop': v.object({ itemId: id }),

  'layout:bounds': v.object({ x: position, y: position, width: dimension, height: dimension }),
  /** A page covering the stage is open (Settings, the Wall; 'setup' is the first-run sheet), so web views hide. Drawers do not use this. */
  'layout:panel': v.object({ panel: v.nullable(v.enum(['settings', 'wall', 'tasks', 'bot', 'setup'])) }),

  // Questions (shared/ask.ts). The chrome page asks its own and says where the question's subject is; the ask page
  // reports its card's size and the answer.
  'ask:open': v.object({ question: questionSchema, about: aboutSchema, still: v.boolean() }),
  'ask:located': v.object({ id: askToken, geometry: geometrySchema }),
  'ask:ready': v.void(),
  'ask:measured': v.object({ id: askToken, width: v.number({ min: 0, max: 4096 }), height: v.number({ min: 0, max: 4096 }) }),
  'ask:answer': v.object({ id: askToken, action: askToken, remember: v.boolean(), byKey: v.boolean(), value: v.optional(v.string({ max: 128 })) }),
  /** Mozel's own path to a security key (main/key-link.ts): the chrome page opened a key's FIDO interface, or could not. */
  'fido:opened': v.object({ link: askToken, ok: v.boolean(), reason: v.nullable(v.enum(['none', 'failed'])) }),
  /** One 64-byte report from the key, in base64url. */
  'fido:input': v.object({ link: askToken, data: v.string({ min: 86, max: 86, pattern: /^[A-Za-z0-9_-]+$/ }) }),

  'download:show': v.object({ id }),
  'download:cancel': v.object({ id }),

  'term:attach': v.object({ sessionId: id }),
  'term:detach': v.object({ sessionId: id }),
  'term:write': v.object({ sessionId: id, data: v.string({ max: 65536 }) }),
  // Whether the shell holds the terminal now (only then does a click on its line move the cursor), and inside tmux the pane's state.
  'term:edit-state': v.object({ sessionId: id }),
  // ⌘↑ / ⌘↓ inside tmux: the previous or next prompt, in tmux's copy mode. `prompts`: prompt texts seen in this terminal,
  // searched for when the shell marks none (OSC 133).
  'term:prompt-jump': v.object({ sessionId: id, back: v.boolean(), prompts: v.array(v.string({ max: 400 }), { max: 40 }) }),
  'term:reply': v.object({ sessionId: id, text: v.string({ max: 8192 }), ai: v.boolean() }),
  'term:resize': v.object({
    sessionId: id,
    cols: v.number({ int: true, min: 2, max: 1000 }),
    rows: v.number({ int: true, min: 1, max: 1000 }),
  }),
  'term:kill': v.object({ sessionId: id }),
  // The rows of a session's tmux pane including scrollback (the window's terminal holds only its screen).
  'term:history': v.object({ sessionId: id, rows: v.number({ int: true, min: 1, max: 2000 }) }),
  // The sessions this window shows (on its stage, not under a covering page); a command ending there is not notified.
  'term:in-view': v.object({ sessionIds: v.array(id, { max: 256 }) }),
  // A terminal tab's own panes: split a pane (the focused one when none is named), close one (confirmed first while a
  // program runs), focus one, drag a divider.
  'term:split': v.object({ itemId: id, paneId: v.optional(id), side: v.enum(['right', 'down']) }),
  'term:pane-close': v.object({ itemId: id, paneId: id }),
  'term:pane-focus': v.object({ itemId: id, paneId: id }),
  'term:pane-ratio': v.object({ itemId: id, splitId: v.string({ min: 1, max: 64 }), ratio: v.number({ min: 0, max: 1 }) }),
  // The shells of a terminal tab shown one at a time: add a shell in the shown one's folder, change how they are shown
  // (one at a time, side by side, stacked), move one along the strip, the strip's menu, and the title a pane's program
  // sets for its shell (a pane does not rename its tab).
  'term:new-shell': v.object({ itemId: id }),
  'term:shells-view': v.object({ itemId: id, view: v.enum(['one', 'row', 'column']) }),
  'term:shell-move': v.object({ itemId: id, paneId: id, index: v.number({ int: true, min: 0, max: 7 }) }),
  'term:shells-menu': v.object({ itemId: id, paneId: v.optional(id) }),
  'term:pane-title': v.object({ sessionId: id, title: v.string({ min: 1, max: 200 }) }),
  /** Whether tmux is installed (for the persistent-sessions switch). */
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

  // Tasks: work given to an agent (shared/tasks.ts). A task is named by its id only; folders are given at creation,
  // never afterwards.
  'task:list': v.void(),
  // The context for a new task: the folder (the named one, or the open project's), its repository, the available agents.
  'task:context': v.object({ cwd: v.optional(v.string({ min: 1, max: 4096 })) }),
  // A task for no project: a new, empty, named folder is created for it.
  'task:scratch': v.void(),
  'task:create': v.object({
    prompt: v.string({ max: 20_000 }),
    presetId: v.string({ min: 1, max: 64 }),
    cwd: v.string({ min: 1, max: 4096 }),
    isolation: v.enum(['worktree', 'local']),
    // Stacked on top of another task.
    onTop: v.optional(v.string({ min: 1, max: 64 })),
    // The branch it starts from, when not the project's current one (local, or origin/…).
    from: v.optional(v.string({ min: 1, max: 200 })),
    // Given the same prompt as other tasks, each on another agent: the race they are compared in.
    race: v.optional(v.string({ min: 8, max: 64, pattern: /^[A-Za-z0-9-]+$/ })),
    // The thread's title when the caller names one (a test, a rule); T3 does not regenerate it then.
    title: v.optional(v.string({ min: 1, max: 200 })),
    // For an agent with a Mozel conversation: its permissions, whether it plans first, its model and effort.
    start: v.optional(
      v.object({
        access: v.optional(v.enum(['supervised', 'accept-edits', 'auto', 'full'])),
        plan: v.optional(v.boolean()),
        model: v.optional(v.nullable(v.string({ min: 1, max: 200 }))),
        effort: v.optional(v.nullable(v.string({ min: 1, max: 64 }))),
        // Its tab opens behind the front one, so the user stays where they are.
        behind: v.optional(v.boolean()),
        // Start time (epoch ms): the task is created now and its first message held until then.
        after: v.optional(v.number({ min: 0, max: 8_640_000_000_000_000 })),
        // Its agent runs in a terminal with the program's own screen, even where Mozel could draw the conversation.
        terminal: v.optional(v.boolean()),
      }),
    ),
    // Images for its first message (a window captured by the system-wide key); never stored with the task.
    images: v.optional(v.array(v.object({ mediaType: v.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: v.string({ max: 7_200_000 }) }), { max: 8 })),
    // The agent chosen on the desk's chip: a host, its provider instance, a model and an effort from its catalog.
    agent: v.optional(aiChoiceSchema),
    // The host whose project it is for: it starts there, never in another host's project for the same folder.
    host: v.optional(v.enum(HOST_IDS)),
    // The issue it starts from (shared/task-issue.ts validates it again).
    issue: v.optional(v.object({ name: v.string({ min: 2, max: 21 }), title: v.string({ max: 2000 }), url: v.string({ min: 9, max: 2000 }) })),
  }),
  'task:changes': v.object({ taskId: id, fresh: v.optional(v.boolean()) }),
  'task:restack': v.object({ taskId: id }),
  // Merges the task's base branch into it; a conflict goes to the task's agent.
  'task:bring-base': v.object({ taskId: id }),
  'task:diff': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }), untracked: v.boolean(), ignoreSpace: v.optional(v.boolean()), sinceHead: v.optional(v.boolean()) }),
  'task:commits': v.object({ taskId: id }),
  'task:commit-diff': v.object({ taskId: id, sha: v.string({ min: 40, max: 64 }), path: v.string({ min: 1, max: 4096 }), ignoreSpace: v.optional(v.boolean()) }),
  'task:search': v.object({ taskId: id, query: v.string({ min: 1, max: 200 }) }),
  'task:viewed': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }), hash: v.nullable(v.string({ min: 4, max: 64 })) }),
  'task:commit': v.object({ taskId: id, message: v.string({ max: 5000 }), files: v.optional(v.array(v.string({ min: 1, max: 4096 }), { max: 2000 })), partial: v.optional(v.array(v.object({ path: v.string({ min: 1, max: 4096 }), leave: v.array(v.string({ min: 3, max: 2000 }), { max: 500 }) }), { max: 200 })) }),
  // Restores one file of the task to how it was when the task began.
  'task:take-back-file': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }) }),
  'task:take-back-hunk': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }), hunk: v.string({ min: 3, max: 2000 }) }),
  'task:merge': v.object({ taskId: id }),
  'task:push': v.object({ taskId: id }),
  // A task's pull request, through the host's own program on the user's machine (main/pull-request.ts). `ask`: query
  // the host (on a press). Without it only local knowledge is returned: whether the program is installed, and the last answer.
  'task:pr': v.object({ taskId: id, ask: v.boolean() }),
  'task:pr-create': v.object({ taskId: id, title: v.string({ min: 1, max: 300 }), body: v.string({ max: 60_000 }), draft: v.boolean() }),
  'task:pr-ready': v.object({ taskId: id }),
  // The position of the asking button (for the menu of other merge methods, when the host allows them).
  'task:pr-land': v.object({ taskId: id, x: v.number(), y: v.number() }),
  // Hands the failing checks, or the review (with its line comments fetched now), to the task's agent.
  'task:pr-hand': v.object({ taskId: id, what: v.enum(['checks', 'review']) }),
  // Submits a pull request review through the conversation's host (T3 Code's `pullRequests.submitReview`), and removes
  // the thread's worktree through that host on the user's press (confirmed first).
  'task:pr-review': v.object({ taskId: id, verdict: v.enum(['approve', 'request-changes', 'comment']), body: v.string({ max: 60_000 }) }),
  'task:worktree-remove': v.object({ taskId: id }),
  // A conversation's heartbeats (shared/schedules.ts; created by `agent:every`): list, remove one, run one now.
  'schedule:list': v.void(),
  'schedule:remove': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'schedule:run': v.object({ id: v.string({ min: 1, max: 64 }) }),
  // Dictation (shared/voice.ts): the user started one (the microphone may be used until it ends), it ended or was
  // abandoned, and the recorded audio, to be transcribed by the program the user named.
  'voice:begin': v.void(),
  'voice:end': v.void(),
  'voice:write': v.object({ wav: v.string({ min: 60, max: WAV_MAX_BASE64 }) }),
  // Settled conversations (shared/agent.ts `settled`): a finished conversation's tab leaves the list but the conversation
  // is kept; restored, it is a tab again in its project's folder. A project's settled ones are listed in a menu.
  'agent:settle': v.object({ itemId: id }),
  'agent:unsettle': v.object({ threadId: id, groupId: v.optional(id) }),
  'group:settled-menu': v.object({ groupId: id, x: v.number(), y: v.number() }),
  // Page marks (shared/page-element.ts): the pointer on or off for a page, a mark removed or highlighted beside the
  // field, and the message sent (with a screenshot of the page).
  'marks:state': v.void(),
  'marks:toggle': v.object({ itemId: id }),
  'marks:drop': v.object({ threadId: id, n: v.number({ min: 1, max: 99 }) }),
  'marks:deepen': v.object({ threadId: id, n: v.nullable(v.number({ min: 1, max: 99 })) }),
  'marks:take': v.object({ threadId: id }),
  // A marked element changed in place (shared/page-element.ts, design): what it shows now; a property or its text changed.
  'marks:look': v.object({ threadId: id, n: v.number({ min: 1, max: 99 }) }),
  'marks:design': v.object({ threadId: id, n: v.number({ min: 1, max: 99 }), prop: v.optional(v.enum([...DESIGN_PROPS])), value: v.optional(v.string({ max: 80 })), text: v.optional(v.nullable(v.string({ max: 300 }))) }),
  // The projects open in Mozel (a project folder in a non-private space), for which user scripts are kept.
  'project:list': v.void(),
  // Opens or folds a conversation's nest in its project's folder.
  'item:nest': v.object({ itemId: id, open: v.boolean() }),
  'project:page': v.object({ groupId: id, page: v.enum(['home', 'changes', 'automations', 'setup', 'team', 'wiki', 'evals', 'board', 'settings']), threadId: v.optional(v.nullable(id)) }),
  // Counts of what a project's conversations did today, and on a press an agent's suggestion for what to do next (shared/digest.ts).
  'project:digest': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // Clones a repository into a chosen folder, or makes a folder a repository (shared/repos.ts).
  'project:clone': v.object({ url: v.string({ min: 1, max: 2000 }), parent: v.string({ min: 1, max: 4096 }) }),
  'project:start-repo': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // A new project by name in a chosen folder, made a repository with a first commit (shared/repos.ts).
  'project:create': v.object({ name: v.string({ min: 1, max: 200 }), parent: v.string({ min: 1, max: 4096 }) }),
  // New Project: pick a folder in main's own dialog (reporting whether it is a repository), then create the project from
  // an existing folder (`folder`) or a new named one (`name`, `parent`), making a repository when `git` is set, and add
  // it to the chosen hosts. The + of a host's Agents: New Agent or New Project….
  'project:pick-folder': v.object({ purpose: v.enum(['folder', 'parent']) }),
  'project:new': v.object({ folder: v.optional(v.string({ min: 1, max: 4096 })), name: v.optional(v.string({ min: 1, max: 200 })), parent: v.optional(v.string({ min: 1, max: 4096 })), git: v.boolean(), hostIds: v.array(v.enum(HOST_IDS), { max: 4 }) }),
  'host:plus-menu': v.object({ x: v.number(), y: v.number() }),
  // Whether a project is a repository with an origin, and publishing one without (shared/repos.ts).
  'project:origin': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  'project:publish': v.object({ folder: v.string({ min: 1, max: 4096 }), name: v.string({ min: 1, max: 100 }), visibility: v.enum(['private', 'public']) }),
  // A lead's team (shared/team.ts): its record and state, whether its agents may talk to each other, the user's message
  // in its chat (to some of them; none named means all), and resuming paused agents.
  'team:log': v.object({ lead: id }),
  'team:talk': v.object({ lead: id, on: v.boolean() }),
  'team:post': v.object({ lead: id, to: v.array(id, { max: 32 }), text: v.string({ min: 1, max: 20_000 }) }),
  'team:resume': v.object({ lead: id }),
  'project:suggest': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // The door (shared/door.ts): what the page may know about it.
  'door:state': v.void(),
  // Mozel's browser tools for T3 Code's agents: the bridge's state, and its lines for an agent's settings, copied to the
  // clipboard or written there on the user's press (after a question that shows the change).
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
  // Quick tasks (shared/quick-tasks.ts): start a stored task on a press, turn a project's auto on or off, list the projects on auto.
  'quick:start': v.object({ id: v.string({ min: 8, max: 64 }) }),
  // A quick chat as an empty tab on the left: created, then started by its first message.
  'quick:new': v.void(),
  'quick:begin': v.object({ itemId: id, words: v.string({ min: 1, max: 20000 }) }),
  'task:labels': v.object({ taskId: id, labels: v.array(v.string({ min: 1, max: 24 }), { max: 5 }) }),
  // A task's column on its project's board, set by the user (null: derived from its state).
  'task:stage': v.object({ taskId: id, stage: v.nullable(v.enum(['todo', 'doing', 'review', 'done'])) }),
  'task:hand-to-folder': v.object({ taskId: id }),
  'task:take-from-folder': v.object({ taskId: id }),
  'task:bring-from-folder': v.object({ taskId: id }),
  'task:restart': v.object({ taskId: id }),
  // Turns a quick chat (a task without a project) into a project of that name, in the chosen folder.
  'task:promote': v.object({ taskId: id, name: v.string({ min: 1, max: 200 }), parent: v.string({ min: 1, max: 4096 }) }),
  'task:to-worktree': v.object({ taskId: id }),
  'task:rename': v.object({ taskId: id, title: v.string({ min: 1, max: 200 }) }),

  // A board's whole file (shared/board.ts): read when its tab is drawn, written on every change.
  'board:read': v.object({ itemId: id }),
  'board:write': v.object({ itemId: id, text: v.string({ max: 2_097_152 }) }),

  // Conversations with agents (main/agent/engine.ts). A thread is named by its id; the page showing one requests it
  // whole once (`agent:view`) and then receives what happens (`agent:event`).
  'agent:list': v.void(),
  // The T3 Code link: its state, pairing with a pasted link, forgetting it, opening T3.
  't3:state': v.void(),
  't3:pair': v.object({ link: v.string({ min: 1, max: 4096 }) }),
  't3:forget': v.void(),
  't3:retry': v.void(),
  't3:open': v.void(),
  // A secret an agent asked for through T3: the values typed on its card by field key, or null for Decline. It has its
  // own channel so that no other call's handler, log or record ever holds a value. Main answers only a secret card
  // waiting in that conversation, and drops the values after the call.
  't3:secret-answer': v.object({
    threadId: id,
    requestId: v.string({ min: 1, max: 64 }),
    values: v.nullable(v.array(v.object({ key: v.string({ max: 200 }), value: v.string({ min: 1, max: 10_000 }) }), { max: 20 })),
  }),
  // Every conversation host (shared/agent-hosts.ts): the state Settings › Agents draws one block from per host, and the
  // same actions by host id. The `t3:*` calls above go through the same registry.
  'hosts:state': v.void(),
  'hosts:enable': v.object({ hostId: v.enum(HOST_IDS), on: v.boolean() }),
  'hosts:pair': v.object({ hostId: v.enum(HOST_IDS), link: v.string({ min: 1, max: 4096 }) }),
  // One-press pairing without pasting, where the host offers it on this Mac (T3 Code's own `t3` command).
  'hosts:pair-quick': v.object({ hostId: v.enum(HOST_IDS) }),
  'hosts:forget': v.object({ hostId: v.enum(HOST_IDS) }),
  'hosts:retry': v.object({ hostId: v.enum(HOST_IDS) }),
  'hosts:open': v.object({ hostId: v.enum(HOST_IDS) }),
  // What each host offers Mozel's own AI (shared/mozel-ai.ts): the ready providers and their models, for Settings' lists.
  'hosts:catalog': v.void(),
  // T3's current snooze presets (from its menu), and T3's row actions offered in the conversation's More menu.
  't3:snooze-times': v.void(),
  't3:thread': v.object({ itemId: id, action: v.enum(['archive', 'delete', 'mark-unread', 'auto-settle-on', 'auto-settle-off', 'copy-path', 'copy-branch', 'copy-id', 'make-project']) }),
  'agent:view': v.object({ threadId: id }),
  // The other agents a conversation can be handed to (presets whose conversations Mozel draws), and the hand-over.
  'agent:others': v.object({ threadId: id }),
  // The other providers the host lets the conversation move to, with their models, or why it cannot.
  'agent:providers': v.object({ threadId: id }),
  'agent:hand-over': v.object({ threadId: id, presetId: v.string({ min: 1, max: 64 }) }),
  // A second opinion: a branch of the conversation handed to another agent, asked to read and change nothing.
  'agent:second-opinion': v.object({ threadId: id, presetId: v.string({ min: 1, max: 64 }) }),
  // Workflows an agent proposed: the list, and the user's run, decline and stop.
  'workflow:list': v.void(),
  'workflow:run': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'workflow:decline': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'workflow:stop': v.object({ id: v.string({ min: 1, max: 64 }) }),
  'workflow:close': v.object({ id: v.string({ min: 1, max: 64 }) }),
  // A task's review guide: its state, and a press that (re)writes it.
  'guide:state': v.object({ taskId: v.string({ min: 1, max: 64 }) }),
  'guide:write': v.object({ taskId: v.string({ min: 1, max: 64 }) }),
  // The commit message and pull request text, written by the task's agent from its changes (on a press).
  'task:words': v.object({ taskId: v.string({ min: 1, max: 64 }) }),
  'task:name': v.object({ taskId: id }),
  // The branches a task may start from, and fetching a pull request's branch to start from (both on a press).
  'task:branches': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // The desk's project shelf: whether each is a repository, and its branch.
  'task:shelf': v.object({ roots: v.array(v.string({ min: 1, max: 4096 }), { max: 12 }) }),
  'task:fetch-branch': v.object({ folder: v.string({ min: 1, max: 4096 }), branch: v.string({ min: 1, max: 200 }) }),
  // API keys for hosts that use one (Bitbucket, GitCafe, Linear, Jira): whether each is stored, storing one, forgetting one. A key is never sent back.
  'host-key:state': v.void(),
  // `vault`: the key stays in that password manager (stored as a reference, not a secret) and is read when first needed.
  'host-key:save': v.object({ host: v.enum(['bitbucket', 'gitcafe', 'linear', 'jira']), key: v.string({ min: 1, max: 2000 }), email: v.optional(v.nullable(v.string({ max: 254 }))), site: v.optional(v.nullable(v.string({ max: 300 }))), vault: v.optional(v.enum(['op', 'pass', 'dl', 'lpass', 'keychain'])) }),
  'host-key:forget': v.object({ host: v.enum(['bitbucket', 'gitcafe', 'linear', 'jira']) }),
  // float:show and float:hide: the floating field over any app is brought up (its key, a test) and dismissed (Escape, or its task started).
  'agent:models': v.void(),
  'agent:resident': v.object({ threadId: id, soul: v.nullable(v.string({ max: 4000 })) }),
  'float:show': v.void(),
  'float:hide': v.void(),
  // The system-wide key's action for the front window (main/app.ts takeFrontWindow).
  'float:shot': v.void(),
  // Tabs lent to a conversation's agent: the menu of what can be lent (at the button), and taking one back.
  'agent:lend-menu': v.object({ threadId: id, x: v.number(), y: v.number() }),
  // An extra folder it may work in: chosen in a dialog (add), or removed.
  'agent:add-dir': v.object({ threadId: id }),
  'agent:sandbox': v.object({ threadId: id, on: v.boolean() }),
  'agent:remove-dir': v.object({ threadId: id, dir: v.string({ min: 1, max: 4096 }) }),
  // A lent terminal's menu, from the chip on its row: hand it back to the agent, or take it back.
  'terminal:lent-menu': v.object({ sessionId: id, x: v.number(), y: v.number() }),
  'agent:take-back': v.object({ threadId: id, itemId: id }),
  // The page's bar while an agent drives it: Take Over (the agent waits, the page is the user's) or Hand Back.
  'agent:take-over': v.object({ itemId: id, on: v.boolean() }),
  // Keep Sign-ins for a conversation's lent tabs: on, or off (confirmed first); and which conversations keep them.
  'agent:keep-sign-ins': v.object({ threadId: id, on: v.boolean() }),
  'agent:kept-sign-ins': v.void(),
  // A Mermaid diagram from an answer, rendered outside this page (main/diagrams.ts): its source, the page's colours, dark or light.
  'diagram:draw': v.object({
    code: v.string({ min: 1, max: 50_000 }),
    dark: v.boolean(),
    vars: diagramVars,
  }),
  // Plan usage as the agents' own programs reported it (one per program).
  'agent:usage': v.void(),
  // The meter's detail was opened (`press`: by a press): the conversation's program is asked for usage again, rate-limited.
  'agent:usage-ask': v.object({ threadId: id, press: v.boolean() }),
  /** The plan limits of the provider a conversation runs on, as its host reads them. */
  'agent:limits': v.object({ threadId: id }),
  // Secrets an agent asks for: a conversation's open requests, and the user's answer (the value, or null to decline).
  'agent:secret-asks': v.object({ threadId: id }),
  'agent:secret-answer': v.object({ threadId: id, id: v.string({ min: 1, max: 64 }), value: v.nullable(v.string({ min: 1, max: 10_000 })) }),
  // A secret card answered from a password manager: which one, where the value is (plus the Keychain account or the
  // KeePassXC database), and a password given to the manager once (KeePassXC's, or Bitwarden's when locked).
  'agent:secret-from': v.object({
    threadId: id,
    id: v.string({ min: 1, max: 64 }),
    vault: v.optional(v.enum(['op', 'bw', 'pass', 'dl', 'kp', 'lpass', 'keychain'])),
    reference: v.string({ min: 1, max: 500 }),
    extra: v.optional(v.nullable(v.string({ max: 1024 }))),
    password: v.optional(v.nullable(v.string({ max: 1024 }))),
  }),
  'secret:providers': v.void(),
  // A heartbeat: these words sent to this conversation every so many minutes, as a schedule (shared/schedules.ts).
  'agent:every': v.object({ threadId: id, every: v.number({ int: true, min: 5, max: 7 * 24 * 60 }), prompt: v.string({ min: 1, max: 20_000 }) }),
  // What an agent left running (a server, a watcher), and stopping one of them.
  'agent:behind': v.object({ threadId: id }),
  'agent:behind-stop': v.object({ threadId: id, pid: v.number({ int: true, min: 2, max: 2 ** 31 }) }),
  // The tail of one process's output, when its agent says where it goes (null when it does not).
  'agent:behind-output': v.object({ threadId: id, pid: v.number({ int: true, min: 2, max: 2 ** 31 }) }),
  // One of the agent's other settings (an AgentOption); the engine accepts only a value the agent offers.
  'agent:option': v.object({ threadId: id, option: v.string({ min: 1, max: 200 }), value: v.union([v.string({ min: 1, max: 200 }), v.boolean()]) }),
  // An image an answer names by a path in its conversation's folder, read as a data: address (or null).
  'agent:picture': v.object({ threadId: id, path: v.string({ min: 1, max: 4096 }) }),
  // The images of a drop that gave the page no file (a file promise, such as a screenshot's thumbnail), from the drag pasteboard.
  'agent:drag-picture': v.void(),
  // A page an agent made (an HTML file in its conversation's folder), opened as a tab without network.
  'agent:open-page': v.object({ threadId: id, path: v.string({ min: 1, max: 4096 }) }),
  /** A page an agent showed through its host (T3's html_render), by its id there, opened beside as a page without network. */
  'agent:open-frame': v.object({ threadId: id, id: v.string({ min: 1, max: 128 }) }),
  /** The same page drawn inside the conversation: its address, framed only by the chrome page. */
  'agent:frame-address': v.object({ threadId: id, id: v.string({ min: 1, max: 128 }) }),
  // A turn cut off when Mozel closed: the agent is told so, and continues.
  'agent:go-on': v.object({ threadId: id }),
  // Mozel's own goal for a conversation (`/goal`): set with text, or paused, resumed, cleared.
  'agent:goal': v.object({ threadId: id, text: v.optional(v.string({ min: 1, max: 2000 })), what: v.optional(v.enum(['pause', 'resume', 'clear'])) }),
  'agent:send': v.object({
    threadId: id,
    text: v.string({ max: 400_000 }),
    // Images as base64, five megabytes each at most (checked again where they are stored).
    images: v.optional(v.array(v.object({ mediaType: v.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: v.string({ max: 7_200_000 }) }), { max: 8 })),
    steer: v.optional(v.boolean()),
    // Held until this time (epoch ms): a message waiting for a usage limit to end. The engine caps how far ahead.
    after: v.optional(v.number({ min: 0, max: 8_640_000_000_000_000 })),
    // This message starts a fresh agent session (`/clear` armed it; T3 Code's `freshContext`).
    fresh: v.optional(v.boolean()),
  }),
  'agent:interrupt': v.object({ threadId: id }),
  'agent:answer': v.object({
    threadId: id,
    requestId: v.string({ min: 1, max: 200 }),
    choice: v.optional(v.enum(['allow', 'allow-session', 'deny'])),
    // How far an allow reaches, from the card's slider (shared/approval-reach.ts); main accepts only a level the request offered.
    reach: v.optional(v.enum(['once', 'conversation', 'project', 'everywhere'])),
    // The agent's own option the press stood for (ACP); main accepts it only when it was offered with the request.
    option: v.optional(v.string({ min: 1, max: 200 })),
    text: v.optional(v.string({ max: 20_000 })),
    answers: v.optional(v.array(v.object({ question: v.string({ max: 64 }), labels: v.array(v.string({ max: 2000 }), { max: 20 }) }), { max: 20 })),
    access: v.optional(v.enum(['supervised', 'accept-edits', 'auto', 'full'])),
    // Attached to a question's answer: images from the field, and main's copies of files the user picked.
    pictures: v.optional(v.array(v.object({ mediaType: v.string({ max: 40 }), data: v.string({ max: 14_000_000 }) }), { max: 10 })),
    files: v.optional(v.array(v.string({ min: 1, max: 4096 }), { max: 10 })),
    // A host's card: the name for a proposed bot, and the parts of an import left out (by index).
    name: v.optional(v.string({ min: 1, max: 64 })),
    leaveOut: v.optional(v.array(v.number({ int: true, min: 0, max: 100 }), { max: 40 })),
  }),
  // Files picked to go with a question's answer, copied into the conversation's folder; returns their names and copies.
  'agent:answer-pick': v.object({ threadId: id }),
  'agent:configure': v.object({
    threadId: id,
    model: v.optional(v.nullable(v.string({ min: 1, max: 200 }))),
    effort: v.optional(v.nullable(v.string({ min: 1, max: 64 }))),
    access: v.optional(v.enum(['supervised', 'accept-edits', 'auto', 'full'])),
    plan: v.optional(v.boolean()),
    // One of the agent's own modes (the engine accepts only one the agent has named).
    mode: v.optional(v.string({ min: 1, max: 200 })),
    // The host's provider the model belongs to (T3's provider instance; another one moves the conversation there).
    instance: v.optional(v.string({ min: 1, max: 200 })),
  }),
  // Removes a model the user added to a preset's list.
  'agent:model-forget': v.object({ presetId: v.string({ min: 1, max: 64 }), model: v.string({ min: 1, max: 200 }) }),
  'agent:queue-edit': v.object({ threadId: id, id, text: v.nullable(v.string({ max: 400_000 })) }),
  'agent:queue-send': v.object({ threadId: id, id }),
  'agent:rewind': v.object({ threadId: id, turnId: id, files: v.boolean() }),
  // A project's score (components/score.ts): its conversations as lines over time, in the requested order.
  'score:lines': v.object({ threadIds: v.array(id, { max: 60 }) }),
  // The commits of the score's conversations (shared/score.ts commitOwner).
  'score:commits': v.object({ threadIds: v.array(id, { max: 60 }) }),
  // The team's threads beside a conversation (shared/commit-threads.ts), and one of their commits opened under its row.
  'threads:commits': v.object({ threadId: id }),
  'threads:commit': v.object({ threadId: id, sha: v.string({ pattern: /^[0-9a-f]{40,64}$/ }) }),
  // Restores a conversation's state from before a rewind, as a separate conversation beside it.
  'score:bring-back': v.object({ asideId: id }),
  // A conversation's states before each rewind, for its menu: when, how long each is kept, how many turns.
  'agent:asides': v.object({ threadId: id }),
  // A branch: a new conversation tab that knows what was said before a turn; and a new session in the same one.
  // `turnId` null: branch at the end, with everything so far. `text`: its first message. `beside`: shown next to the original.
  'agent:fork': v.object({ threadId: id, turnId: v.nullable(id), text: v.optional(v.string({ max: 400_000 })), beside: v.optional(v.boolean()) }),
  'agent:fresh': v.object({ threadId: id }),
  // The agent's program restarts with its next message, keeping the conversation, so it rereads its files.
  'agent:restart': v.object({ threadId: id }),
  // Revokes a permission granted beyond once, from its receipt in the conversation (shared/approval-reach.ts).
  'agent:leave-undo': v.object({ threadId: id, leaveId: id }),
  // The same from Agent setup's list of permissions granted in conversations (Forget).
  'approvals:forget': v.object({ leaveId: id }),
  // The harness as layers (shared/harness.ts): what the agent is given, and a change described in words.
  'harness:get': v.object({ threadId: id }),
  // `newFile`: a recommended part to add, a new file inside the harness's own paths (checked in main) offered for editing.
  'harness:propose': v.object({ threadId: id, words: v.string({ min: 1, max: HARNESS_WORDS_MAX }), newFile: v.optional(v.string({ min: 1, max: 300 })) }),
  'harness:apply': v.object({ threadId: id, proposalId: id }),
  'harness:drop': v.object({ proposalId: id }),
  'harness:audit': v.object({ threadId: id }),
  // What the project's conversations with this agent did with its harness (Agent setup, stage 2): Mozel's own record.
  'harness:use': v.object({ threadId: id }),
  // The commits that touched the harness's files in the project (Agent setup, stage 3), read from git.
  'harness:history': v.object({ threadId: id }),
  // A recommended setup (stage 4): the conversation's agent asked once, read-only, on the user's press.
  'harness:recommend': v.object({ threadId: id }),
  'agent:turn-files': v.object({ threadId: id, turnId: id }),
  'agent:turn-diff': v.object({ threadId: id, turnId: id, path: v.string({ min: 1, max: 4096 }) }),
  'agent:draft': v.object({ threadId: id, text: v.string({ max: 400_000 }) }),
  // Snoozes until a time (epoch ms), or wakes (null).
  'agent:snooze': v.object({ threadId: id, until: v.nullable(v.number({ min: 0, max: 8_640_000_000_000_000 })) }),
  'agent:stash': v.object({ threadId: id, text: v.string({ max: 400_000 }) }),
  // The composer's stash (shared/stash.ts): list, stash text, restore one (it leaves the list), drop one.
  'stash:list': v.void(),
  'stash:add': v.object({ threadId: id, text: v.string({ min: 1, max: 400_000 }) }),
  'stash:take': v.object({ id }),
  'stash:drop': v.object({ id }),
  'agent:seen': v.object({ threadId: id }),
  'agent:image': v.object({ threadId: id, name: v.string({ min: 1, max: 140 }) }),
  // Another app's window for the field: the available windows, and a screenshot of one.
  'agent:windows': v.void(),
  // macOS denied something one of Mozel's own pages needed; a card says where to allow it.
  'system:refused': v.object({ kind: v.union([v.literal('microphone'), v.literal('camera'), v.literal('screen')]) }),
  'agent:window-shot': v.object({ threadId: id, id: v.string({ min: 1, max: 200 }) }),
  'agent:catalog': v.object({ presetId: v.string({ min: 1, max: 64 }) }),
  // Whether a preset's program can be started (it is on the PATH of the user's shell).
  'agent:installed': v.object({ presetId: v.string({ min: 1, max: 64 }) }),
  // The pull requests of a conversation's repository, for its `#` completion (asked of the host's program when `#` is typed).
  'agent:pulls': v.object({ threadId: id }),
  // The pull requests of a folder's repository, for the home's "From a pull request…" (on a press).
  'task:pulls': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // A task's pull request review threads: read on a press; written with the user's gh after confirmation.
  'task:pull-threads': v.object({ taskId: id }),
  'task:pull-comment': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }), line: v.number({ int: true, min: 1, max: 10_000_000 }), startLine: v.nullable(v.number({ int: true, min: 1, max: 10_000_000 })), side: v.enum(['LEFT', 'RIGHT']), body: v.string({ min: 1, max: 20_000 }) }),
  'task:pull-reply': v.object({ taskId: id, commentId: v.number({ int: true, min: 1, max: Number.MAX_SAFE_INTEGER }), body: v.string({ min: 1, max: 20_000 }) }),
  'task:pull-resolve': v.object({ taskId: id, threadId: v.string({ min: 9, max: 125, pattern: THREAD_ID }), resolved: v.boolean() }),
  // Its open issues, for the home's "From an issue or PR…" (on a press).
  'task:issues': v.object({ folder: v.string({ min: 1, max: 4096 }) }),
  // The agents Mozel knows by name (shared/agent.ts `KNOWN_AGENTS`): whether each program is installed, and the preset that starts it, if any.
  'agent:known': v.void(),
  // Creates a preset for a known agent whose program is installed and has none yet.
  'agent:adopt': v.object({ id: v.string({ min: 1, max: 32 }) }),
  'agent:find-files': v.object({ threadId: id, query: v.string({ max: 300 }) }),
  // A file the agent named, opened with the system's app for it; a terminal in the conversation's folder, as a tab beside it.
  'agent:open-file': v.object({ threadId: id, path: v.string({ min: 1, max: 4096 }), line: v.optional(v.number({ int: true, min: 1, max: 10_000_000 })) }),
  'task:open-file': v.object({ taskId: id, path: v.string({ min: 1, max: 4096 }) }),
  'agent:open-terminal': v.object({ threadId: id }),
  'agent:paste-to-terminal': v.object({ threadId: id, text: v.string({ min: 1, max: 100_000 }), run: v.optional(v.boolean()) }),
  // What the conversation's commands serve locally, opened beside it: the one address, or a menu of them.
  'agent:open-served': v.object({ threadId: id }),
  'agent:export': v.object({ threadId: id, format: v.enum(['markdown', 'json']) }),
  // Saves part of a conversation as a user file: main's save dialog, then a toast's Show in Finder.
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
  'inbox:clear': v.void(),
  'notify:try': v.void(),
  // The first-run sheet (shared/first-run.ts): whether this window shows it now (main records that it was shown before
  // answering), that it was closed, what was found on this Mac, and an import from a found browser (by the browser name
  // main gave, never a path; Settings' import uses it too).
  'setup:begin': v.void(),
  'setup:end': v.object({ started: v.boolean() }),
  'setup:look': v.void(),
  'setup:import': v.object({ browser: v.string({ min: 1, max: 64 }), what: v.enum(['bookmarks', 'history']) }),
  // Claude Code's plugins and skills (shared/plugins.ts), as its own program lists them, for the harness view.
  'plugins:list': v.object({ project: v.nullable(v.string({ min: 1, max: 4096 })) }),
  // A project's skills and MCP servers in each provider's own files (main/skills-mcp.ts): read, preview a change, write, undo.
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
  // Imports a past CLI session into the host chosen on the desk (null: the first host that can take one).
  'agent:cli-import': v.object({ program: v.enum(['claude', 'codex']), id: v.string({ min: 36, max: 36 }), hostId: v.nullable(v.enum(HOST_IDS)) }),
  'agent:cli-import-to': v.object({ hostId: v.nullable(v.enum(HOST_IDS)) }),
  'agent:token-limit': v.object({ threadId: id, tokens: v.nullable(v.number({ int: true, min: 1_000, max: 1_000_000_000 })) }),
  'agent:helper-stop': v.object({ threadId: id, callId: v.string({ min: 1, max: 200 }) }),
  'agent:shell': v.object({ threadId: id, command: v.string({ min: 1, max: 4000 }) }),
  'agent:sent': v.void(),
  'agent:preview': v.object({ threadId: id }),
  'agent:preview-stop': v.object({ threadId: id }),
  'agent:previews': v.void(),
  // Orca's bots (shared/orca-bots-ipc.ts).
  ...orcaBotsInvokeSchemas,
} as const satisfies Record<string, Schema<unknown>>;

export type InvokeChannel = keyof typeof invokeSchemas;
export type InvokeRequest<K extends InvokeChannel> = Infer<(typeof invokeSchemas)[K]>;

interface InvokeResponses extends OrcaBotsInvokeResponses {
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
  'shell:top-hold': void;
  'space:remove': void;
  'window:buttons': void;
  /** Window points from the content's top left (possibly past its edges); `screenEdge`: which sides touch the display's edge. */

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
  'media:now': NowPlaying | null;
  'media:control': { done: boolean };
  'data:export': { path: string | null };
  'data:import': { path: string | null };
  'site:menu': void;

  'layout:set': void;
  'layout:ratio': void;
  'layout:divider-menu': void;
  'layout:assign': void;
  'layout:remove-pane': void;
  'layout:swap': void;
  'layout:move-pane': void;
  'layout:drag': void;
  'layout:pictures': { pictures: Array<{ itemId: string; image: string; width: number; height: number; anchor: 'left' | 'center'; left: string; right: string }> };
  'layout:picture-hide': void;
  'layout:picture-show': void;
  'layout:insert': void;
  'split:tidy': void;
  'split:arrange': void;
  'agent:pick-cwd': { path: string | null };
  'ext:list': ExtensionSummary[];
  'ext:pick': { summary: ExtensionSummary | null };
  'ext:add': void;
  'ext:remove': void;
  'ext:enable': void;
  'ext:store-install': { added: boolean };
  'ext:bring': { added: boolean };
  'ext:update': { updated: number };
  'ext:accept-update': void;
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
  /** The address the share menu opened for; null when there is nothing to share (no page, no web address, not macOS). */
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
  /** How many pages moved to History › Archived. */
  'tray:keep': { moved: number };
  'group:remove-item': void;
  'group:rename': void;
  'group:toggle': void;
  'group:ungroup': void;
  'group:close': void;
  'blocker:allow': void;
  'nav:capture': { path: string | null };
  'layout:panes': void;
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
  /** What Mozel knows of an address before its page has loaded (its previous title, the site's icon). */
  'history:known': { title: string; icon: string | null };
  /** Whether the last input in the sender's window (any of its pages, the palette included) was a key, so nothing animates. */
  'input:keyed': boolean;

  'palette:query': PaletteAnswer;
  'palette:suggest': { query: string; suggestions: string[] };
  'palette:run': void;
  'palette:close': void;
  'palette:size': void;
  'palette:show': void;
  'sheet:show': void;
  'sheet:hide': void;
  'sheet:mirror': void;
  'sheet:ready': void;
  'sheet:act': void;
  'sheet:hold': void;
  'sheet:field': void;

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
  'fido:opened': void;
  'fido:input': void;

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
  /** `unfiltered`: filters from the repository's own configuration that were not run (main/git.ts). */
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
  /** `members`: the lead first, then its children that have a conversation; `talk`: whether they may talk to each other. */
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
  /** Saved: an id main keeps for the path (for Show in Finder) and the file name; null when the dialog was cancelled. */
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
 * Channels only the preload sends, which the page's `invoke` refuses: their payload is made in the preload (the path of
 * a dropped File, which Electron gives only for a real file), so the page cannot forge it.
 */
export const PRELOAD_ONLY_CHANNELS: ReadonlySet<InvokeChannel> = new Set<InvokeChannel>(['project-icon:drop']);

// ---------------------------------------------------------------------------
// Event channels: main -> renderer
// ---------------------------------------------------------------------------

export interface EventPayloads extends OrcaBotsEventPayloads {
  'state:update': AppStateSnapshot;
  'term:data': { sessionId: string; data: string };
  'term:exit': { sessionId: string; exitCode: number | null };
  'term:sessions': PtySessionInfo[];
  /** To the ask page: draw this question, place its card here, or draw nothing. */
  'ask:show': AskShow;
  'ask:place': AskPlace;
  'ask:clear': { id: string | null };
  /** To the ask page: the keyboard reached the question by a command (F6); focus an answer. */
  'ask:focus': { id: string };
  /** To the chrome page: report where this is and keep reporting while it moves; or stop. */
  'ask:locate': { id: string; about: About };
  'ask:release': { id: string };
  /** To the chrome page: the tabs with an off-screen question (their page is behind); their rows are marked. */
  'ask:waiting': { itemIds: string[] };
  /** To the chrome page: open a security key's FIDO interface for Mozel's own path (main/key-link.ts), send it a report, close it. */
  'fido:open': { link: string };
  'fido:write': { link: string; data: string };
  'fido:close': { link: string };
  'download:update': DownloadInfo;
  'status:url': { itemId: string; url: string };
  /** The now-playing strip's content at the foot of the left sidebar (main/now-playing.ts); null for nothing. */
  'media:update': NowPlaying | null;
  /** To the page's window: the pointer over it meant that window edge (shared/edge-reach.ts). */
  'shell:edge': { itemId: string; side: 'left' | 'right' };
  /** Focus mode: the window's top row comes back (the pointer is at the window's top) or goes (main/top-reveal.ts). */
  'shell:top': { out: boolean };
  'ui:command': { command: UiCommand };
  /** A new quick chat starts with these words as its first message (⌘T's "Ask in a new Quick Chat"). */
  'ui:ask-quick-chat': { words: string };
  /** Settings opens at this page (from the menu bar). */
  'ui:settings': { section: SettingsPage; heading?: string };
  'find:result': { itemId: string; activeMatchOrdinal: number; matches: number; finalUpdate: boolean };
  /** The palette found text in a conversation: its tab scrolls to it (`entry`), and Find opens on the word. */
  'find:show': { itemId: string; text: string; entry: string };
  /** Carries the glass setting so the palette matches the window's glass. */
  'palette:open': { query: string; mode: PaletteMode; material: MaterialSettings; windowHeight: number; draft: boolean };
  /**
   * The palette's window was hidden: the page resets to its empty field so it reopens on it; or, with `keep`, it keeps
   * ⌘T's unfinished text and rows, which the next ⌘T in that space reopens.
   */
  'palette:closed': { keep: boolean };
  /** To a sheet: the chrome page's store, whole (`full`) or its changed parts, as JSON. */
  'sheet:state': { json: string; full: boolean };
  /** To a sheet: its window came out or went. */
  'sheet:shown': { shown: boolean };
  /** To the chrome page: a sidebar action taken in a sheet, and its arguments as JSON. */
  'sheet:act': { side: 'left' | 'right'; name: string; args: string };
  /** To the chrome page: the pointer left a sheet; or a sheet's page asks for the whole store (`ready`). */
  'sheet:away': { side: 'left' | 'right' };
  'sheet:wanted': { side: 'left' | 'right' };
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
  /** Every project's icon, by its folder; sent whenever one changes. */
  'project-icons:update': ProjectIcons;
  /** The right sidebar's manual order, every place's list; sent whenever one changes. */
  'right-order:update': RightOrder;
  /** Move Up or Move Down chosen in a row's menu (`token`: the one the menu was requested with). */
  'ui:order-move': { token: string; by: -1 | 1; keys: boolean };
  /** `run`: Return follows the paste (a code block's Run in terminal, on the user's press). */
  'term:paste': { sessionId: string; text: string; run?: boolean };
  /** The window is closing: a board changed a moment ago must be written now (answered with `boards:kept`). */
  'boards:keep': null;
  /** A board's file changed on disk (another program wrote it): its tab rereads it. */
  'board:changed': { itemId: string };
  /** Development only: composited screenshots draw web view captures into the chrome page. */
  'dev:snapshot': { panes: Array<{ itemId: string; image: string }>; overlay: string | null; ask: { image: string; x: number; y: number; width: number; height: number } | null };
  'settings:changed': Settings;
  'ext:changed': ExtensionSummary[];
  /** A brief message; with `undo`, it offers to restore a just-settled conversation or a just-archived project. */
  'toast': { message: string; undo?: { threadId: string } | { unarchive: string; hostId?: string | null; all?: boolean } | { unarchiveMany: string[] } };
  /** What the right sidebar's Archived holds, whenever that changes. */
  'archive:area': ArchiveArea;
  /** `paneId`: the pane of a split terminal tab the menu was opened on; absent: the focused one. */
  'term:menu-action': { itemId: string; action: TerminalMenuAction; paneId?: string };
  'term:tail': { sessionId: string; tail: string[]; lastOutputAt: number };
  /** The tasks not put away, whenever the list or one of them changes. */
  'tasks:update': Task[];
  /** A task agent's tab asked for its task (its menu): the Tasks page opens at it. */
  'task:show': { taskId: string };
  /** A project's evals changed (a run made, a cell checked). */
  'evals:update': { folder: string };
  /** A step was recorded in a conversation's turn; how many it has now. */
  'recording:update': { threadId: string; turnId: string; steps: number };
  /** The lent tabs agents are driving (main/driving.ts), each with its driving conversation and title. */
  'agent:driving': DrivenTab[];
  /** The conversations whose lent tabs keep sign-ins on this Mac, whenever that changes. */
  'agent:kept-sign-ins': string[];
  /** The user pressed on a page an agent drives: the keyboard goes to that page's Stop. */
  'agent:drive-focus': { itemId: string };
  /** A project's wiki started or finished being written. */
  'project:wiki-written': { folder: string };
  /** A conversation's own window asks the main window for its review, its harness or its agent's page. */
  'conversation:handed': { itemId: string; what: 'review' | 'turn' | 'harness' | 'setup'; threadId?: string; turnId?: string | null };
  /** A review's own window hands something to the main window (the tab is already in front). */
  'review:handed': { what: 'tab' | 'comment' | 'new-task'; itemId?: string; text?: string };
  /** The terminals (tab ids) in their own windows; their panes here show that. */
  'terminal:out': { itemIds: string[] };
  /** Every conversation's summary line, whenever what the sidebar shows of one changes. */
  'agents:update': ThreadSummary[];
  /** A host link's state changed: every host's card (Settings › Agents shows one block per host). */
  'hosts:update': AgentHostCard[];
  /** What was reported while the user looked elsewhere, newest first (the inbox at the foot of the sidebar). */
  'inbox:update': InboxEntry[];
  /** Per conversation whose project has a dev server (Preview), by id: what its bar shows. */
  'previews:update': Record<string, PreviewState>;
  /** The recurring tasks, whenever the list changes or one of them runs. */
  'schedules:update': ScheduleView[];
  /** The door was opened or closed, or its rules changed. */
  'door:update': DoorView;
  'review:update': { taskId: string };
  /** A conversation's host reports that its branch, working tree or pull request changed (T3 Code's git status stream, its shell row): the review rereads. */
  'task:t3-vcs': { taskId: string };
  'ui:labels': { itemId: string };
  /** T3's Custom… snooze from a row's menu: the conversation's own menu opens with its time field. */
  'ui:snooze-custom': { itemId: string };
  'drafts:update': TaskDraft[];
  'agent:kept-unread': { threadId: string };
  /**
   * A new quick chat's first message is being started by its host: its empty tab shows the text as the user's bubble at
   * once and stays the chat's only tab. `words: null` when the host refused; the text goes back into its field.
   */
  'quick:starting': { itemId: string; words: string | null };
  /** The page-marking pointer turned on or off, or its mark count changed. */
  'marks:update': MarksView | null;
  /**
   * Start a Conversation About This Page (the Agent menu of a page's bar): the New Task card opens with this text. `clip`:
   * what of the page or board goes beside the card's field as a chip.
   */
  'page:converse': { text: string; clip?: ContextClip };
  /** The user opened a page's conversation panel: its field takes the keyboard; `keys`: opened by a key, no motion. */
  'pagechat:focus': { itemId: string; keys: boolean };
  /** A page element was marked for a conversation: its number, its name, and what the agent is told about it. */
  'agent:mark': { threadId: string; n: number; name: string; words: string };
  /** A mark was removed on the page itself. */
  'agent:unmark': { threadId: string; n: number };
  /** A prompt link was followed: the New Task card opens with its draft (it starts nothing by itself). */
  'task:draft': { prompt: string; folder: string | null; presetId: string | null; model: string | null; hidden: boolean; repo: string | null; repoFound: boolean; onTop: { id: string; title: string } | null };
  /** The workflows agents proposed changed (proposed, a phase, a task's end, how one ended). */
  'agent:workflows': Workflow[];
  'guide:update': { taskId: string };
  /** Something the score shows of a conversation changed outside the conversation itself: a summary was written, or a stash changed. */
  'score:update': { threadId: string };
  /** A lead's team said or did something; its record is reread. */
  'team:update': { lead: string };
  /** The floating field over any app came up again: the open windows are reread, and the keyboard goes to its field. */
  'float:shown': { at: number; picture?: FloatPicture; problem?: string };
  'host-keys:update': HostKeysView;
  /** A program reported its plan usage: every program's usage as currently known. */
  'agent:usage': AgentUsage[];
  /** A conversation's agent's secret requests changed (main/agent/secret-asks.ts). */
  'agent:secret-asks': { threadId: string; asks: SecretAsk[] };
  /** What an agent left running changed (main/agent/behind.ts). */
  'agent:behind': { threadId: string; processes: BehindProcess[] };
  /** One numbered event in one conversation; the page applies them in order on top of what `agent:view` returned. */
  'agent:event': { threadId: string; seq: number; event: AgentEvent };
  /** What a page, a board or a window hands a conversation: one chip beside its field. */
  'agent:clip': { threadId: string; clip: ContextClip; toast?: string };
  'agent:insert': { threadId: string; text: string; /** Replaces the toast's usual text, shown even while the conversation is in view (the send picker's "Sent to …"). */ toast?: string };
  /** From a terminal's menu: that terminal's selection goes to the conversation's field, as printed. */
  'agent:quote-from': { itemId: string; threadId: string; text?: string };
  'agent:attach': { threadId: string; mediaType: 'image/png' | 'image/jpeg'; data: string; text?: string; app?: string; title?: string };
  'pw:changed': { hosts: string[] };
  'card:changed': { count: number };
  'fill:show': FillShow;
  'fill:active': { id: string; index: number };
  'fill:clear': { id: string | null };
  'picker:show': PickerShow;
  /** A key pressed on the page while the picker is open and the page kept the keyboard (opened from the page's menu by pointer). */
  'picker:key': { id: string; key: string; shift: boolean };
  'picker:clear': { id: string | null };
  /** To the chrome page: the page whose bar's Agent button has the picker open (null: none); `back`: that button retakes the keyboard. */
  'picker:state': { itemId: string | null; back: string | null };
  'update:status': UpdateStatus;
  /** The window gained or lost focus (timers that wait for the user pause meanwhile). */
  'window:focus': { focused: boolean };
  /** A native menu asked for an inline rename in the sidebar. */
  'ui:rename': { kind: 'group' | 'space' | 'bookmark' | 'bookmark-folder' | 'split'; id: string };
}

export type TerminalMenuAction = 'copy' | 'paste' | 'select-all' | 'clear' | 'find' | 'ask-command';

export type EventChannel = keyof EventPayloads;

export const eventChannels = [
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
  'fido:open',
  'fido:write',
  'fido:close',
  'download:update',
  'status:url',
  'media:update',
  'shell:edge',
  'shell:top',
  'ui:command',
  'ui:ask-quick-chat',
  'ui:settings',
  'find:result',
  'find:show',
  'palette:open',
  'palette:closed',
  'sheet:state',
  'sheet:shown',
  'sheet:act',
  'sheet:away',
  'sheet:wanted',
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
 * The preload passes only the channels above, and `api.on` of an unlisted one throws during page start (the rest of
 * the page's start then does not run). An unlisted event is a type error here, which names it.
 */
type UnlistedEvent = Exclude<EventChannel, (typeof eventChannels)[number]>;
export const everyEventListed: [UnlistedEvent] extends [never] ? true : UnlistedEvent = true;

// ---------------------------------------------------------------------------
// The bridge the preload exposes as `window.mozel`
// ---------------------------------------------------------------------------

type InvokeArgs<K extends InvokeChannel> = InvokeRequest<K> extends undefined ? [] : [payload: InvokeRequest<K>];

