// Sidebar: title bar, spaces, the agents' field, favorites, the list in its sections, dock,
// downloads. Lists are rebuilt from the store on every render with FLIP animations. A page's
// address, its site and its chips are on the bar of its pane (components/stage.ts).

import { isHelperTitle } from '../../shared/mozel-ai.ts';
import { atHome, belongsTo, type Home, type HomedItem } from '../../shared/home.ts';
import { botChatOwners } from '../../shared/orca-bots.ts';
import { botChatsOf, botShelf, drawBotSummary } from './orca-bots-shelf.ts';
import { kindSign, kindsOf, type HostKind, type KindInfo } from './host-dividers.ts';
import type { BotTarget } from './orca-bots.ts';
import { HOST_SECTIONS, hostSection, SECTION_NAMES, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, type AgentPreset, type Bookmark, type DownloadInfo, type Favorite, type InboxEntry, type Item, type SceneSlot, type KindSectionName, type SectionName, type Space, type SpaceLens, type Split, type TabGroup, type WebItem, type AgentItem } from '../../shared/ipc.ts';
import { HOST_IDS, hostOfConversation, type AgentHostCard, type AgentHostId } from '../../shared/agent-hosts.ts';
import { foldedUnder, shownSections, type ProjectSection, type SectionMark } from '../../shared/project-sections.ts';
import { pinboardAway, pinboardIn, pinboardKey, pinboardTitle, type PinboardEntry, type PinboardPlace } from '../../shared/pinboard.ts';
import { PROJECT_PAGE_TITLE, type ArchiveArea, type ProjectPage } from '../../shared/ipc.ts';
import { sessionsOf } from '../../shared/term-panes.ts';
import { displayHost } from '../../shared/url.ts';
import { InboxView } from './inbox.ts';
import { waitList } from '../../shared/inbox-count.ts';
import { countWords, showCount } from '../lib/count.ts';
import { NowPlayingStrip } from './now-playing.ts';
import { openNewProject } from './new-project.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { clear, formatBytes, h, icon, shortenPath } from '../lib/dom.ts';
import { dashBannerArt, keepBannerCentred } from './dash-banner.ts';
import { sessionDot } from '../lib/dots.ts';
import { cleanDashboardName, DASHBOARD_NAME_MAX, dashboardName } from '../../shared/dash-styles.ts';
import { EASE_OUT, enter, flipTo, placeIndicator, pop, prefersReducedMotion, snapshotPositions } from '../lib/motion.ts';
import { hexColour, luminance, parseColour } from '../../shared/colour.ts';
import { colourPalette, paletteHasFocus, refocusPalette } from './colour-palette.ts';
import { iconPicker } from './icon-picker.ts';
import { openFolderColour, openProjectIcon } from './project-icon.ts';
import { projectMarkOf, tintMark } from '../lib/project-mark.ts';
import { archiveRows } from './project-archive.ts';
import { agentsKey, BOTS_KEY, moved, ordered, projectsKey, stepped, TEAMS_KEY } from '../../shared/right-order.ts';
import { projectMarkKey } from '../../shared/project-icons.ts';
import { spaceIconSvg, spaceMark } from '../lib/space-mark.ts';
import { ownGlyph, spaceIcon, type SpaceIconId, type SpaceMark } from '../../shared/space-icons.ts';
import { orbitIn, taskOfItem, taskStateIn, type Store, type UiState } from '../store.ts';
import { agentCardLines, BEAD_RANK, beadSays, figureOf, labelsFrom, parentOf, subagentHasRow, titleOf, waitedWords, type Task, type TaskDraft } from '../../shared/tasks.ts';
import { draftLine } from '../../shared/quick-tasks.ts';
import { agentBall, ballState, orbitWords } from '../lib/pixel-ball.ts';
import { twinkleMark } from '../lib/twinkle.ts';
import { figureToneOf } from '../lib/team-hue.ts';
import { conversationMark } from '../lib/conversation-mark.ts';
import { BEAD_SAYS, conversationOfAddress, threadCalls, type Bead } from '../../shared/agent.ts';
import { inLens, liveLens, projectOf, showsBookmarks } from '../../shared/lens.ts';
import { dayFolded, dayName, trayDays, trayKeepOf, traysShown, type TrayKeep } from '../../shared/trays.ts';
import { LIST_ORDERS, MEMBER_SAYS, ORDER_SAYS, orderMembers, type ListMember, type ListOrder, type MemberKind } from '../../shared/list-order.ts';
import { isOrdinaryPage } from '../../shared/ordinary-pages.ts';
import { duplicates, filterCounts, filterOn, KIND_SAYS, matchesFilter, NO_FILTER, TAB_KINDS, TAB_TRAITS, toggled, TRAIT_SAYS, type TabFacts, type TabFilter, type TabKind, type TabTrait } from '../../shared/tab-filter.ts';
import { MAX_PANES, arrange, arrangePatternsFor, arrangedAs, leaves, type ArrangePattern, type Tree } from '../../shared/layout.ts';
import { layoutGlyph } from '../lib/layout-glyph.ts';
import { folderGlyph, itemIcon, kindTile, projectGlyph, slotIcon, splitGlyph } from '../lib/kind-icon.ts';
import { boardFolder, itemTitle } from '../../shared/items.ts';
import { keyboardDriven } from '../lib/input.ts';
import { IS_MAC, withMod } from '../lib/platform.ts';
import { leavePicture } from '../lib/picture.ts';
import { ScrollKeeper, type KeptPlace } from '../lib/scroll-keep.ts';
import { SwipeReader } from '../../shared/swipe.ts';

/** The icon of an order (null: the generic sort icon, shown while the list is as arranged). */
function orderGlyph(order: ListOrder | null, size: number): SVGSVGElement {
  return icon(order === null ? 'sort' : order === 'arranged' ? 'gripv' : order === 'newest' ? 'newest' : order === 'oldest' ? 'oldest' : 'kinds', size);
}

/** What a folder (or the list) holds: a plain tab or a whole split. */
type SidebarEntry = { kind: 'item'; item: Item } | { kind: 'split'; split: Split };

/**
 * Where a drop among the bookmarks lands: in `folder` (null: the top level), right before `beforeId` (null: at the end of
 * that folder), and the mark that says so on the list (the rule, a folder's row, a line before or after a row, a line at
 * the end of the section).
 */
interface BookmarkSpot {
  folder: string | null;
  beforeId: string | null;
  mark: HTMLElement;
  as: 'drop' | 'drop-before' | 'drop-after' | 'drop-end';
}

export interface SidebarActions {
  /**
   * The right sidebar's Inbox changed: how many wait on the user (the Dock's badge), and which conversations wait (each
   * space's mark counts its own).
   */
  waiting?: (count: number, conversations: ReadonlySet<string>) => void;
  /** The conversations the Inbox holds now, for the spaces' marks; null before the right sidebar has drawn. */
  waitingConversations?: () => ReadonlySet<string> | null;
  /** One of Orca's bots or groups pressed under Orca's rule: its page over the stage; a new one's sheet. */
  openBot: (target: BotTarget) => void;
  /** One of Orca's bots pressed: its Home Chat on the stage. */
  openBotChat: (botId: string) => void;
  /** A task kept for later, pressed in its project's folder: the card, with its words, to start it. */
  openDraft: (draft: TaskDraft) => void;
  /** The Dashboard's row: the dashboard to the front with the keyboard in its Launcher, or (pressed again) away. */
  openDashboard: () => void;
  /** The sidebar has to stay out for `reason` (it may be folded, or only peeking); `release` ends that. */
  hold: (reason: string) => void;
  release: (reason: string) => void;
  openUrl: (input: string, itemId: string | undefined) => void;
  activateItem: (itemId: string) => void;
  /** The review of a task: what it changed, its commits and pull request. */
  review: (taskId: string) => void;
  closeItem: (itemId: string) => void;
  /** Brings a conversation that was just settled back, from the toast that said so. */
  undoSettle: (threadId: string) => void;
  /** Says that the filter closed tabs together, with an Undo that brings them back. */
  closedTogether: (count: number) => void;
  /** Says that the broom closed the ordinary pages, with an Undo that puts them back where they stood. */
  closedPages: (closeId: string, count: number) => void;
  /** Puts the pages the broom closed back. */
  bringPagesBack: (closeId: string) => void;
  /** Brings the tabs the filter closed together back. */
  undoClose: (count: number) => void;
  moveItem: (itemId: string, toIndex: number) => void;
  moveItemToSpace: (itemId: string, spaceId: string) => void;
  newTab: () => void;
  newTerminal: () => void;
  newBoard: () => void;
  /** The card for a new task, for `folder`'s project when given; `hostId`: begun from that host's section. */
  newTask: (folder?: string, hostId?: AgentHostId) => void;
  togglePanel: (panel: 'agents' | 'history' | 'settings' | 'bookmarks' | 'tasks' | 'dashboard') => void;
  toggleSidebar: () => void;
  /** Folds the right sidebar (the projects) away, or brings it back. */
  toggleProjects: () => void;
  /** A project's tab pressed in the right sidebar: shown in this window's space, whichever space held it (`project:show`). */
  showProjectItem: (itemId: string) => void;
  /** A helper's row pressed (a sub-agent with no transcript of its own): its lead's conversation, at its call. */
  showHelper: (leadItemId: string, title: string) => void;
  blurToContent: () => void;
  openFavorite: (id: string, background: boolean) => void;
  addFavorite: (url: string) => void;
  moveFavorite: (id: string, toIndex: number) => void;
  toggleMute: (itemId: string, muted: boolean) => void;
  zoom: (itemId: string, action: 'in' | 'out' | 'reset') => void;
  dragItem: (itemId: string | null) => void;
  /** Show `itemId` and `otherId` side by side (the first on the left / in its pane). */
  splitWith: (itemId: string, otherId: string) => void;
  swapPanes: (pane: number, withPane: number) => void;
  insertPane: (pane: number, itemId: string, zone: 'left' | 'right' | 'top' | 'bottom' | 'auto') => void;
  assignPane: (pane: number, itemId: string) => void;
  toggleFocus: () => void;
  terminalFind: (itemId: string, text: string, forward: boolean, next: boolean) => { matches: number; index: number };
  terminalFindClear: (itemId: string) => void;
  /** An extension of the Chrome Web Store, whose page is in front: fetched, shown, added on a yes. */
  addFromStore: (id: string, itemId: string) => Promise<void>;
  report: (err: unknown) => void;
}



/** A section named by a row of the Archived (a host's id as main said it, or null): a host Mozel knows, else Mozel's own. */
const sectionOf = (hostId: string | null): AgentHostId | null => HOST_IDS.find((one) => one === hostId) ?? null;

const MIN_WIDTH = SIDEBAR_MIN;
/** How long the list keeps to the row of a tab that has just come to the front. */
const FOLLOW_MS = 800;
/** Favorites stand in rows of six, two rows when folded: with more, the twelfth tile stands for the rest. */
const FAVORITES_FOLD = 12;
const MAX_WIDTH = SIDEBAR_MAX;
/** How long the sidebar takes to slide from one space to the next (a pointer asked; a key never slides). */
const SLIDE_MS = 240;
/** How long a disc shows that something was dropped on it. */
const LANDED_MS = 700;
/** How long a list of downloads that a download opened stays after the last one ended, and after the pointer left. */
const DOWNLOADS_LINGER_MS = 5000;
const DOWNLOADS_AFTER_LEAVE_MS = 1500;
/** What of the favorites belongs to the open space and goes with it; the tiles kept in every space stay where they are. */
const OWN_TILES = '.fav-cell:not(:has(> .fav.every)), .fav-more, .fav-empty';
/** `OWN_DROPS`: what in the list says itself what a drop on it means (not the open room "at the end"). */
/** A row's key for the list's glide: a tab's id, or a split's (its row). */
const listKey = (el: HTMLElement): string | null => el.dataset['id'] ?? (el.dataset['split'] ? `split:${el.dataset['split']}` : (el.dataset['flip'] ?? null));
/** What glides on the right when its list changed: rows, splits' rows, and a project's head under a host. */
const RIGHT_FLIP = '.item, .panes-row, .tab-group-head[data-flip]';
/** How far a bookmark folder's rows stand in from it: the list's own step (a folder of tabs, a conversation's nest). */
const BOOKMARK_STEP = 18;
const OWN_DROPS = '.item, .group, .panes-row, .bookmarks-section, .side-rule';

/** A sign in the colour chosen for it, or as it is. */
function tinted<T extends HTMLElement | SVGElement>(sign: T, colour: string | undefined): T {
  if (colour) tintMark(sign, colour);
  return sign;
}

/** A time as the inbox says it: now, 5m, 2h, 3d. */
function agoShort(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86_400)}d`;
}

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
/** The same time in words, for a screen reader: just now, 5 minutes ago, 2 hours ago, yesterday. */
function agoWords(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? RELATIVE.format(-Math.floor(s / 60), 'minute') : s < 86_400 ? RELATIVE.format(-Math.floor(s / 3600), 'hour') : RELATIVE.format(-Math.floor(s / 86_400), 'day');
}

/** What was told, by its sign: finished, asks the user, stopped, a terminal's bell. */
const TOLD_SIGN = { done: 'check', asks: 'bell', failed: 'alert', bell: 'terminal' } as const;

/**
 * What a list carries, shared by the two sidebars: a tab dragged from the left lands in a project's folder on the
 * right, a project's page dragged from the right lands among the browsing tabs. A tab, a split or a folder.
 */
const carried: { item: string | null; split: string | null; group: string | null } = { item: null, split: null, group: null };

/** Which side of the window a sidebar stands on: the left is a space's (browsing), the right the window's (projects). */
export type SidebarSide = 'left' | 'right';

/**
 * A project's tab or conversation: it stands in the right sidebar, never in the left list. A quick chat stands on
 * the left among the tabs, as a page does. The tabs of a folder no linked host knows (`hostless`) stand on the
 * left, in their folder (the right shows only what linked hosts know); a conversation never does.
 */
function ofProjects(item: Item, space: Space | null, hostless: ReadonlySet<string>): boolean {
  if (item.kind === 'agent' && item.quick !== true) return true;
  if (item.kind === 'project') return true;
  const groupId = projectOf(item, space);
  return groupId !== null && !hostless.has(groupId);
}

export class Sidebar {
  readonly el: HTMLElement;
  private fleetEl: HTMLElement;
  private favoritesEl: HTMLElement;
  private pinnedEl: HTMLElement;
  /**
   * The list's sections (projects at the top, then the bookmarks, then everything else): each named section begins
   * with a thin rule that wears its sign at the start, and a section with nothing in it has no rule. The rules and the
   * two kept parts (the bookmarks, the pinned rows) are never taken out of the list; the rows between them are redrawn.
   */
  private projRule: HTMLElement;
  /** The right sidebar's Archived: its rule at the bottom of the projects, folded until pressed (not kept). */
  private archRule: HTMLElement;
  private archGap: HTMLElement;
  private archOpen = false;
  /**
   * One rule per enabled host of conversations: its sign is the host's own mark, and under it stand the host's
   * projects with their conversations. Made once per host and kept (its button keeps the keyboard), hidden while the
   * host is off. The projects' own rule (the cube) is left for the projects no host knows.
   */
  private hostRules = new Map<AgentHostId, HTMLElement>();
  /** The kinds' rules under the hosts' heads (Orca's Bot teams, Bots and Agents; T3 Code's Agents), kept. */
  private kindRules = new Map<KindSectionName, HTMLElement>();
  /**
   * The right sidebar's places with a manual order, each as the last drawing listed it whole (by key: a host's
   * projects, a project's conversations under a host, Orca's bots and teams). Not while searching.
   */
  private orderLists = new Map<string, string[]>();
  /** The row being dragged within such a place: its place and its id (rows are drawn anew under a drag; this is not). */
  private orderDrag: { key: string; id: string } | null = null;
  /** The row whose menu offered Move Up and Move Down last, by the token it was asked with. */
  private orderAsked: { token: string; key: string; id: string } | null = null;
  /** Until when what the right list draws stands at once (a move chosen in a menu that a key opened: no glide). */
  private orderStillUntil = 0;
  /** A row's menu is being opened by a key (its Move Up and Move Down then move without a glide). */
  private menuByKey = false;
  private orderSeq = 0;
  /**
   * The left sidebar's trays under their hosts: a line with the host's mark in its middle above each linked host's
   * trays, like the right sidebar's heads; made once and kept. The trays of folders no linked host knows stay under
   * the trays' own rule, after them (there is no line for "no host").
   */
  private leftHostRules = new Map<AgentHostId, HTMLElement>();
  /** The roots of this drawing's folders no linked host knows: their trays are their folders, never tray rows. */
  private hostlessRoots = new Set<string>();
  /** The hosts' lines and their trays, which stand above the trays' own rule (which keeps the trays no host knows). */
  private traysBefore: HTMLElement[] = [];
  private pinRule: HTMLElement;
  /**
   * The projects' trays on the left: a rule with the tray's sign above the bookmarks, and under it one tray per
   * project, holding what its agents made and what is kept for it. Its tools hold the press that shows the empty ones.
   */
  private trayRule: HTMLElement;
  private trayTools: HTMLElement;
  /** Whether the empty trays are shown (this window's, not kept: a press shows them, to drop a page into one). */
  private traysAll = false;
  /** The bookmarks' rule: it stands whenever the view shows the bookmarks, with none too, and takes a drop that makes one. */
  private bookmarksHead: HTMLElement;
  /** The ordinary section's tools, at its rule's right end: the broom and the order. */
  private restTools: HTMLElement;
  private restToolsSig = '';
  /** Where the rest of the list begins, under whatever section stands above it: a rule without a sign. */
  private restRule: HTMLElement;
  private listEl: HTMLElement;
  private indicator: HTMLElement;
  /** The row the indicator was last put on (the tab in front, or the folder that holds it), and the list's width then. */
  private indicatorAt: HTMLElement | null = null;
  private listWidth = -1;
  private spacesEl: HTMLElement;
  /** What is under the strip belongs to the open space: the page changes with it, the stage clips its slide. */
  private stageEl: HTMLElement;
  private pageEl: HTMLElement;
  /** The page of the space that was left, sliding out. */
  private ghost: HTMLElement | null = null;
  /** When the pointer last asked for another space (a disc, a swipe, a drop on a disc). */
  private slideAsked = 0;
  /** The slide in progress: when it began and how far (px, signed) the new page came from. */
  private sliding: { start: number; shift: number } | null = null;
  /** True while a render draws another space than the last one did. */
  private switched = false;
  private readonly swipe = new SwipeReader();
  /** The disc something was just dropped on. */
  private landed: { spaceId: string; at: number } | null = null;
  private stripKey = '';
  /** The empty disc after the last space: where the next one goes. */
  private addSpaceBtn: HTMLButtonElement;
  /** Under the open space's row: its pinned items, its list, the New Tab row. Never taken out of the page, so its scroll position stays. */
  private openEl: HTMLElement;
  private colourPop: HTMLElement | null = null;
  /** A space's icon picker, next to its row, and where the keyboard goes back to when it closes. */
  private iconPop: HTMLElement | null = null;
  private iconFrom: { spaceId: string; field: HTMLInputElement | null; back: HTMLElement | null } | null = null;
  /** The rename in the strip hears what the icons chose while it is open (it is kept through the strip's redraws). */
  private editorSync: ((space: Space) => void) | null = null;
  /** The layouts a split can be arranged in, open beside its row. */
  private arrangePop: HTMLElement | null = null;
  /** The card that says what a favorite holds (a split, a folder), and the favorite it is for. */
  private favCard: HTMLElement | null = null;
  private favCardFor: string | null = null;
  /**
   * The favorite whose tile was pressed while the pointer has not left the tile's place, and the
   * bookmark whose tab was closed from its row while the pointer has not left that button. Both
   * end when the pointer is seen outside the place (the listener on the sidebar): the tiles and
   * rows are made anew under a pointer at rest, and an element that was never entered never
   * fires `mouseleave`.
   */
  private favPressed: { id: string; place: DOMRect } | null = null;
  private closedAtBookmark: { id: string; place: DOMRect } | null = null;
  private favCardTimer: number | null = null;
  /** The favorite whose tile the pointer rests on. Kept here, not asked of the tile: tiles are drawn again under a resting pointer. */
  private favHover: string | null = null;
  /** A favorite taken out by the keyboard from its tile's ×, and its place: the keyboard goes to the tile that takes that place. */
  private favRemovedByKey: { id: string; index: number } | null = null;
  private statusEl: HTMLElement;
  private downloadsEl: HTMLElement;
  private downloadsBtn: HTMLButtonElement;
  /** What the list of downloads shows (its rows are built anew only when it changes, so a pressed or focused row stays). */
  private downloadsSig = '';
  /** The countdown that puts away a list a download opened, and whether it ended while the user was in it. */
  private downloadsTimer: number | null = null;
  private downloadsHeld = false;
  /** The pointer is in the list: set by its own moves, so a list that opens under a resting pointer is not held by it. */
  private downloadsPointer = false;
  /**
   * The Dashboard's row: one press brings the dashboard to the front with the keyboard in its Launcher, a second the
   * page that was in front.
   */
  private dashBtn: HTMLButtonElement;
  private dashNameEl: HTMLElement;
  /** When the pointer last pressed the Dashboard's banner (0: a key did): only such a press moves its surface. */
  private dashPressedAt = 0;
  /** The name the user gave the dashboard (Settings' `dashboardName`; empty: "Dashboard"). */
  private dashName = '';
  /** The field the dashboard's name is typed in, standing in the button's place while it is up. */
  private dashRename: HTMLElement | null = null;
  private homeWrap: HTMLElement;
  /** The presets, as main last gave them (for the kept rows' agent names). */
  private presets: AgentPreset[] = [];
  private presetsAt = 0;
  private waitsToldBtn: HTMLButtonElement;
  private waitsSig = '';
  /** What was told, under the row while open: a scroller of its own; entries kept by id and marked in place, never drawn anew. */
  private toldEl: HTMLElement;
  private toldList: HTMLElement;
  private toldReadAll: HTMLButtonElement;
  private toldClear: HTMLButtonElement;
  private readonly toldEntries = new Map<string, HTMLElement>();
  private toldSig = '';
  /** Open or closed, for as long as this window's chrome page lives (as the lens is): nothing of it is kept on disk. */
  private toldOpen = false;
  /** The entry the keyboard was last at: the list's one stop for Tab (↑ ↓ move inside it). */
  private toldAt: string | null = null;
  /** Tasks whose row was a kept row a moment ago: their figure fills in with colour, inside the row. */
  private readonly picked = new Map<string, number>();
  private lastDrafts = new Map<string, TaskDraft>();
  private draggingSpace: string | null = null;
  private editingGroup: string | null = null;
  /** Conversations whose nest was folded by a press while one of its tabs was in front (that tab): it stays folded. */
  private readonly nestShut = new Map<string, string | null>();
  /** A nest folded by a press while children in it asked (their thread ids): it opens again only for a new ask. */
  private readonly askShut = new Map<string, string>();
  private editingSplit: string | null = null;
  /** A split header being dragged (the whole block moves); shared by both sidebars (`carried`). */
  private get draggingSplit(): string | null {
    return carried.split;
  }
  private set draggingSplit(id: string | null) {
    carried.split = id;
  }
  /** A folder header being dragged (the folder and everything in it moves); shared by both sidebars. */
  private get draggingGroup(): string | null {
    return carried.group;
  }
  private set draggingGroup(id: string | null) {
    carried.group = id;
  }
  private renameDraft: { key: string; value: string } | null = null;
  /** The filter of the tab list (the search row, or `/`): words, kinds and traits; none = everything. */
  private filter: TabFilter = NO_FILTER;
  private filterEl: HTMLElement;
  private filterInput: HTMLInputElement;
  /** The chips of kinds and traits, drawn again only when what they show changes (a redraw under a press loses the click). */
  private filterChips: HTMLElement;
  private chipSig = '';
  /** The search row under the favorites: the lock of a focus, the field, the magnifier. */
  private lensRow: HTMLElement;
  /** The lock of a focus on one project, at the start of the search row; a press ends the focus. */
  private focusChip: HTMLElement;
  private searchBtn!: HTMLButtonElement;
  /** The search is in use: its field has the keyboard, or words, a chip or the order by need are on. */
  private searching = false;
  private lensSig = '';
  private orderPop: HTMLElement | null = null;
  /** The tab in front when the list was last drawn: one that comes to the front behind the view ends the view. */
  private lensFront: string | null = null;
  /** What the broom would close now: the ordinary pages the list shows, as counted at the last drawing. */
  private sweepIds: string[] = [];
  /**
   * A press under way on something that can be pressed here (a row, a cell, a button), and the state that came while
   * it was down: drawn when the press is let go, after its click. The rows are made anew at every change of any tab,
   * and a press whose row was replaced between its down and its up never becomes a click (a press lasts 100 to 200
   * ms; a page that keeps changing its title can redraw the list more often than that).
   */
  private pressing = false;
  private heldState: UiState | null = null;
  private pressCap = 0;
  /**
   * The times an order by time reads (when each tab was last in front). Held while the pointer is over the list, so
   * that a row pressed there does not move away from under it; it takes its place once the pointer leaves.
   */
  private times: Record<string, number> = {};
  private overList = false;
  /** The list arranged by what its tabs need (the filter panel's switch; it ends with the panel). */
  private byNeed = false;
  private byNeedBtn!: HTMLButtonElement;
  /** The copies of pages open more than once that can be closed with nothing lost (shared/tab-filter.ts duplicates). */
  private extraCopies: string[] = [];
  /** What plays, at the foot of the left sidebar (components/now-playing.ts); none on the right. */
  private nowPlaying: NowPlayingStrip | null;
  /** Bookmarks stand in the list, under the projects, below a rule with their sign; the drawer (⇧⌘B) is the manager view. */
  private bookmarksEl: HTMLElement;
  /** Every favorite shows (kept across restarts); folded, two rows and a tile for the rest. */
  private favoritesOpen = false;
  /** How many favorites the last drawing had: one more than that is one the user just added. */
  private favoriteCount: number | null = null;
  private editingBookmark: string | null = null;
  private editingFolder: string | null = null;
  private draggingBookmark: string | null = null;
  private draggingFolder: string | null = null;
  /** `kbdKey`: the keyboard cursor on a sidebar row: an item id, `group:<id>` or `split:<id>`. */
  /** The lists are being drawn again: a field that loses the keyboard now was taken out, not left. */
  private redrawing = false;
  private kbdKey: string | null = null;
  /**
   * The cursor is drawn only while the keyboard is in the list and has moved it. A row chosen
   * with the pointer is where the arrows go on from, not something to mark (a ring there would
   * stay on that row when another tab comes to the front).
   */
  private cursorLive = false;
  /** The item in front at the last redraw of the list: when it changes, the cursor and the list follow it. */
  private lastActiveId: string | null = null;
  /** What the last full drawing of the list was made from (everything but which tab is in front): `frontOnly`. */
  private drawnFrom: { refs: unknown[]; snap: string } | null = null;
  /** The tab row whose name is being edited (a field that is drawn again with what was typed, like a folder's). */
  private editingItem: string | null = null;
  /** The task's tab whose labels are being written in its row. */
  private editingLabels: string | null = null;
  private groupClickTimer = 0;
  private previewEl: HTMLElement | null = null;
  private previewTimer: number | null = null;
  private previewFor: string | null = null;
  /** The tab whose preview is due (the pointer came to its row and has not left). */
  private previewWaits: string | null = null;
  private toastEl: HTMLElement;
  /** What the toast says now, with what it offers: it is drawn again only when that changes (a button redrawn under a press loses it). */
  private toastSaid = '';
  private findBar: HTMLElement;
  private findInput: HTMLInputElement;
  private findCount: HTMLElement;
  private findItemId: string | null = null;
  private editingSpace: string | null = null;
  /** The tab being dragged; shared by both sidebars (`carried`). */
  private get dragging(): string | null {
    return carried.item;
  }
  private set dragging(id: string | null) {
    carried.item = id;
  }
  private draggingFavorite: string | null = null;
  private lastSpaceId: string | null = null;
  private readonly store: Store;
  /** The right sidebar's inbox; null on the left. */
  private inbox!: InboxView;
  private readonly actions: SidebarActions;
  /** Which side this sidebar is: the left draws a space, the right the window's projects. */
  readonly side: SidebarSide;
  /** The right sidebar's sections that are folded away: the window's, kept by main with the chrome's shape (`shell.projectFolds`). */
  private projectFolds: Set<SectionName>;
  /** The right sidebar's note when there is no project anywhere. */
  private emptyNote: HTMLElement;
  /** The right sidebar's tiles, its pin's rule and its pinned rows; made on both sides, placed on the right. */
  private pbTiles: HTMLElement;
  private pbPinRule: HTMLElement;
  private pbPins: HTMLElement;
  /**
   * The right sidebar's own search, under the tiles: its words narrow the projects, conversations, bots and groups;
   * kept in `this.filter.text` of the right's instance (the left's chips are not here).
   */
  private prSearchRow: HTMLElement;
  private prSearchInput: HTMLInputElement;
  private prSearchBtn: HTMLButtonElement;
  /** The tile or pinned row being carried, by its entry's id (a tile carries nothing else). */
  private pbDragging: string | null = null;
  /** The right's pinboard as the last drawing had it, for a drop that names what is carried by its tab or folder. */
  private pbBoard: readonly PinboardEntry[] = [];

  constructor(store: Store, actions: SidebarActions, side: SidebarSide = 'left') {
    this.store = store;
    this.actions = actions;
    this.side = side;
    this.projectFolds = new Set(api.boot?.shell?.projectFolds ?? []);
    this.emptyNote = h('div', { class: 'projects-empty', hidden: true, attrs: { role: 'status' } }, 'No projects yet');
    this.pbTiles = h('div', { class: 'pb-tiles', attrs: { role: 'group', 'aria-label': 'Project favorites' } });
    this.prSearchInput = h('input', { class: 'pr-search-input', type: 'search', placeholder: 'Search projects', spellcheck: false, attrs: { 'aria-label': 'Search projects', autocomplete: 'off' } });
    this.prSearchInput.addEventListener('input', () => {
      this.filter = { ...NO_FILTER, text: this.prSearchInput.value.trim() };
      this.render(this.store.state);
    });
    this.prSearchInput.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeProjectSearch();
      } else if (event.key === 'Enter') {
        // The first row that matches opens, as the left's search opens its first tab.
        this.listEl.querySelector<HTMLElement>('.item, .pane-cell')?.click();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.listEl.focus();
        this.moveCursor(1);
      }
    });
    this.prSearchBtn = h(
      'button',
      {
        class: 'iconbtn pr-search-btn',
        type: 'button',
        title: 'Search projects',
        attrs: { 'aria-label': 'Search projects', 'aria-pressed': 'false' },
        on: { mousedown: (event) => event.preventDefault(), click: () => (filterOn(this.filter) || document.activeElement === this.prSearchInput ? this.closeProjectSearch() : this.prSearchInput.focus()) },
      },
      icon('search', 14),
    );
    this.prSearchRow = h('div', { class: 'pr-search', attrs: { role: 'search' } }, this.prSearchInput, this.prSearchBtn);
    for (const name of ['focusin', 'focusout'] as const) this.prSearchRow.addEventListener(name, () => this.drawProjectSearch());
    this.pbPinRule = this.makeRule('pinned', 'pb-pin-rule', icon('pin', 12));
    // (Not `pin-rule`: tests find the left's rule by that class alone.)
    this.pbPins = h('div', { class: 'pb-pins', hidden: true, attrs: { role: 'group', 'aria-label': 'Pinned projects and conversations' } });
    // How long a row's question has waited counts on by itself, in place: no row is drawn again for it.
    window.setInterval(() => {
      for (const time of this.el.querySelectorAll<HTMLElement>('.item-line-time[data-since]')) time.textContent = waitedWords(Date.now() - Number(time.dataset['since']));
      // And how long ago each thing was told, in the list under the bell.
      for (const entry of this.toldEntries.values()) this.sayAgo(entry);
    }, 30_000);



    this.findInput = h('input', { type: 'text', placeholder: 'Find in page', spellcheck: false });
    this.findInput.addEventListener('input', () => this.find(false));
    this.findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.find(true, !event.shiftKey);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.hideFind();
        this.actions.blurToContent();
      }
    });
    this.findCount = h('span', { class: 'count' });
    this.findBar = h(
      'div',
      { class: 'findbar', hidden: true },
      icon('search', 13),
      this.findInput,
      this.findCount,
      h('button', { class: 'iconbtn sm', title: 'Previous match', on: { click: () => this.find(true, false) } }, icon('back', 12)),
      h('button', { class: 'iconbtn sm', title: 'Next match', on: { click: () => this.find(true, true) } }, icon('forward', 12)),
      h('button', { class: 'iconbtn sm', title: 'Close', on: { click: () => this.hideFind() } }, icon('x', 12)),
    );

    // No part of the sidebar wears a text label: its parts are told apart by their shape, and their
    // names are kept for assistive technology and tooltips.
    this.favoritesEl = h('div', { class: 'favorites', attrs: { role: 'group', 'aria-label': 'Favorites' } });
    this.installFavoritesDrop();
    this.installFavoriteCard();
    // The pinned rows stand in the list (under the bookmarks, under a rule with the pin), in a part of their own that takes
    // a drop to pin.
    this.pinnedEl = h('div', { class: 'list pinned', hidden: true, attrs: { role: 'group', 'aria-label': 'Pinned' } });
    this.pinnedEl.addEventListener('dragover', (event) => {
      if (this.dragging || this.draggingSplit) {
        event.preventDefault();
        if (!(event.target as HTMLElement).closest('.item, .panes-row')) this.pinnedEl.classList.add('drop');
      }
    });
    this.pinnedEl.addEventListener('dragleave', (event) => {
      if (!this.pinnedEl.contains(event.relatedTarget as Node | null)) this.pinnedEl.classList.remove('drop');
    });
    this.pinnedEl.addEventListener('drop', (event) => {
      this.pinnedEl.classList.remove('drop');
      if ((!this.dragging && !this.draggingSplit) || (event.target as HTMLElement).closest('.item, .panes-row')) return;
      event.preventDefault();
      event.stopPropagation();
      this.dropHere(null, false, { groupId: null, pinned: true });
    });
    // No words: a rule says what follows it by the sign at its start, and the sign is the button that folds what
    // follows; pointed at, the chevron stands in its place, as a folder's. Folded, the rule keeps its sign and its
    // line only (no count).
    const rule = (section: SectionName, kind: string, sign: Node, ...rest: Node[]): HTMLElement => this.makeRule(section, kind, sign, ...rest);
    this.projRule = rule('projects', 'proj-rule', projectGlyph(12));
    this.pinRule = rule('pinned', 'pin-rule', icon('pin', 12));
    // The ordinary section is what a browser keeps: the globe; its tools at the rule's end.
    this.restTools = h('span', { class: 'rule-tools' });
    this.restRule = rule('browsing', 'rest-rule', icon('globe', 12), this.restTools);
    this.trayTools = h('span', { class: 'rule-tools' });
    this.trayRule = rule('trays', 'tray-rule', icon('tray', 12), this.trayTools);
    // A drop on a rule does what a drop on its section does, folded or not: the pin's pins, the ordinary section's lands at
    // its end (the bookmarks' rule makes a bookmark: `drawBookmarks`).
    this.pinRule.addEventListener('dragover', (event) => {
      if (!this.dragging && !this.draggingSplit) return;
      event.preventDefault();
      event.stopPropagation();
      this.pinRule.classList.add('drop');
    });
    this.pinRule.addEventListener('dragleave', () => this.pinRule.classList.remove('drop'));
    this.pinRule.addEventListener('drop', (event) => {
      this.pinRule.classList.remove('drop');
      if (!this.dragging && !this.draggingSplit) return;
      event.preventDefault();
      event.stopPropagation();
      this.dropHere(null, false, { groupId: null, pinned: true });
    });
    this.restRule.addEventListener('dragover', (event) => {
      if (!this.carries()) return;
      event.preventDefault();
      event.stopPropagation();
      this.restRule.classList.add('drop');
    });
    this.restRule.addEventListener('dragleave', (event) => {
      if (!this.restRule.contains(event.relatedTarget as Node | null)) this.restRule.classList.remove('drop');
    });
    this.restRule.addEventListener('drop', (event) => {
      this.restRule.classList.remove('drop');
      if (!this.carries()) return;
      event.stopPropagation();
      this.landAtEnd(event);
    });
    this.indicator = h('div', { class: 'indicator' });
    this.bookmarksEl = h('div', { class: 'bookmarks-section', hidden: true, attrs: { role: 'group', 'aria-label': 'Bookmarks' } });
    // The bookmarks' rule is made once and kept (its button keeps the keyboard through the list's redraws).
    this.bookmarksHead = rule(
      'bookmarks',
      'bookmarks-head',
      icon('bookmark', 12),
      h(
        'span',
        { class: 'actions' },
        h('button', { class: 'iconbtn sm manage', title: 'Manage bookmarks', on: { click: () => this.actions.togglePanel('bookmarks') } }, icon('expand', 12)),
      ),
    );
    this.bookmarksHead.hidden = false;
    // A drop on the rule, a row or anywhere else in the bookmarks' part of the list is read in one place (`bookmarkSpot`).
    this.bookmarksEl.append(this.bookmarksHead);
    // Top to bottom: the projects, the bookmarks, the pinned rows, everything else (`renderItems` puts the projects' rows
    // after their rule and the rest at the end).
    // The right sidebar's list holds the hosts' rules and the cube's (placed by `renderProjects`); the bookmarks, the
    // pins and the ordinary section are the left's.
    // The right's Archived: a rule like the others, its sign the archive's box, at the bottom of the projects (the gap
    // before it takes the room the list leaves); its sign folds and unfolds what it holds.
    this.archGap = h('div', { class: 'parch-gap', hidden: true, attrs: { 'aria-hidden': 'true' } });
    this.archRule = h(
      'div',
      { class: 'side-rule parch-rule folded', hidden: true },
      h('button', { class: 'chev rule-sign', type: 'button', on: { click: () => this.toggleArchived() } }, h('span', { class: 'ico' }, icon('archive', 12)), icon('chevron', 11)),
      h('span', { class: 'rule-line' }),
    );
    this.listEl = side === 'right' ? h('div', { class: 'list' }, this.indicator, this.pbPinRule, this.pbPins, this.projRule, this.archGap, this.archRule) : h('div', { class: 'list' }, this.indicator, this.projRule, this.trayRule, this.bookmarksEl, this.pinRule, this.pinnedEl, this.restRule);
    this.filterInput = h('input', { class: 'filter-input', type: 'search', placeholder: 'Search tabs', spellcheck: false, attrs: { 'aria-label': 'Search tabs', autocomplete: 'off' } });
    this.filterInput.addEventListener('input', () => {
      this.filter = { ...this.filter, text: this.filterInput.value.trim() };
      this.render(this.store.state);
    });
    this.filterInput.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeFilter();
      } else if (event.key === 'Enter') {
        // Open the first match.
        const first = this.listEl.querySelector<HTMLElement>('.item, .pane-cell');
        first?.click();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.listEl.focus();
        this.moveCursor(1);
      }
    });
    this.filterChips = h('div', { class: 'filter-chips', attrs: { role: 'group', 'aria-label': 'Show only' } });
    // Escape from a chip closes the filter as it does from the field.
    this.filterChips.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.closeFilter();
    });
    // Under the search row while the search is in use: the order by need, then a chip for each kind and trait.
    this.byNeedBtn = h(
      'button',
      {
        class: 'iconbtn sm by-need',
        title: 'Arrange by need: what needs you, what works, what waits for review, then the rest',
        attrs: { 'aria-pressed': 'false', 'aria-label': 'Arrange by need' },
        on: {
          click: () => {
            this.byNeed = !this.byNeed;
            this.byNeedBtn.setAttribute('aria-pressed', String(this.byNeed));
            this.byNeedBtn.classList.toggle('on', this.byNeed);
            this.render(this.store.state);
          },
        },
      },
      icon('layers', 12),
    );
    this.filterEl = h('div', { class: 'filter-panel', hidden: true }, this.byNeedBtn, this.filterChips);
    // Escape from anywhere in the panel (its switch, its clear button) ends it, as from the field and the chips.
    this.filterEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      this.closeFilter();
    });
    this.nowPlaying = side === 'left' ? new NowPlayingStrip({ report: (err) => this.actions.report(err) }) : null;
    // Arrow keys walk the rows once a list has focus (click a row, or ↓ from the filter field).
    // The list keeps the row of the tab in front in sight while it settles after a change, and
    // lets go as soon as the user scrolls.
    // A list that changed its width (the sidebar's edge dragged, its width restored) has rows of another width: the
    // mark of the tab in front takes theirs at once, in the same frame and without gliding, as a key's change is shown.
    new ResizeObserver(() => {
      const width = this.listEl.clientWidth;
      if (width !== this.listWidth) {
        this.listWidth = width;
        if (this.indicatorAt?.isConnected) placeIndicator(this.indicator, this.indicatorAt, true);
      }
      this.followActive();
    }).observe(this.listEl);
    for (const name of ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const) this.listEl.addEventListener(name, () => (this.followUntil = 0), { passive: true });
    if (side === 'left') this.listKeeper = new ScrollKeeper(this.listEl, { items: '.item', key: 'data-id' });
    // (The pinned rows are inside the list: one element takes the keyboard for all of it.)
    this.listEl.tabIndex = -1;
    this.listEl.addEventListener('keydown', (event) => this.onListKey(event));
    // The keyboard left the list: its cursor is no longer shown.
    this.listEl.addEventListener('focusout', () => {
      this.cursorLive = false;
      this.applyCursor();
    });
    this.favoritesOpen = api.boot?.shell?.favoritesOpen ?? false;
    const dropAtEnd = (event: DragEvent): void => {
      this.openEl.classList.remove('drop-end');
      // The bookmarks' part of the list is theirs, down to the next rule, the room under their last row too: a tab let
      // go there goes into the bookmarks, not to the bottom of the tabs.
      const spot = this.bookmarkSpot(event);
      if (spot) {
        event.preventDefault();
        this.dropInBookmarks(spot, event.altKey);
        return;
      }
      // A row, a block, a split's row, the bookmarks and the rules say what a drop on them means, or that it means nothing.
      if ((event.target as HTMLElement).closest(OWN_DROPS)) return;
      this.landAtEnd(event);
    };

    // The + under the list opens the menu of new things, as a right-click on the sidebar does (New Folder is in it).
    const plus: HTMLButtonElement = h(
      'button',
      {
        class: 'newtab',
        type: 'button',
        title: 'New: a tab, a split, a terminal, a quick chat, a task, a board or a folder',
        attrs: { 'aria-label': 'New', 'aria-haspopup': 'menu' },
        on: {
          click: () => {
            const box = plus.getBoundingClientRect();
            this.openNewMenu(box.left, box.bottom + 4, null);
          },
        },
      },
      icon('plus'),
    );
    const newRow = h('div', { class: 'newrow' }, plus);
    // The search row under the favorites: the field always there, the magnifier at the row's end, the lock of a focus
    // at its start. The magnifier begins a search (the keyboard in the field) or ends one; a press on it does not take
    // the keyboard from the field first.
    this.searchBtn = h(
      'button',
      {
        class: 'iconbtn search-btn',
        type: 'button',
        title: 'Search tabs',
        attrs: { 'aria-label': 'Search tabs', 'aria-pressed': 'false' },
        on: { mousedown: (event) => event.preventDefault(), click: () => (this.searching ? this.closeFilter() : this.openFilter()) },
      },
      icon('search', 14),
    );
    this.focusChip = h('span', { class: 'search-focus', hidden: true });
    // The field and its magnifier, nothing between them; what waits says so on its own row.
    this.lensRow = h('div', { class: 'search-row', attrs: { role: 'search' } }, this.focusChip, this.filterInput, this.searchBtn);
    // In use while the keyboard is in the row or the panel under it, or while words, a chip or the order by need are on.
    const inSearch = (node: EventTarget | null): boolean => node instanceof Node && (this.lensRow.contains(node) || this.filterEl.contains(node));
    for (const part of [this.lensRow, this.filterEl]) {
      part.addEventListener('focusin', (event) => {
        if (this.searching || (event.target as HTMLElement).closest('.search-focus')) return;
        this.searching = true;
        this.chipSig = '';
        this.render(this.store.state);
      });
      part.addEventListener('focusout', (event) => {
        if (!this.searching || inSearch(event.relatedTarget) || filterOn(this.filter) || this.byNeed) return;
        this.searching = false;
        this.render(this.store.state);
      });
    }
    // An order by time holds still under the pointer (`times`): pressing a row there brings it to the front, which would
    // move it. Once the pointer leaves, the list takes the order the times give. Not while something is dragged: a drag
    // that begins leaves the pointer's events (Chromium cancels them), and rows drawn again then lose the drag.
    this.listEl.addEventListener('pointerenter', () => (this.overList = true));
    this.listEl.addEventListener('pointerleave', () => {
      this.overList = false;
      const order = this.store.activeSpace()?.order;
      if ((order !== 'newest' && order !== 'oldest') || this.carries()) return;
      const live = this.store.state.snapshot?.lastActive ?? {};
      if (Object.entries(live).some(([id, at]) => this.times[id] !== at)) this.render(this.store.state);
    });
    this.openEl = h('div', { class: 'space-open' }, this.lensRow, this.filterEl, this.listEl, newRow);
    // The tabs' part of the sidebar takes a drop anywhere on it: on a row the row says where, and on
    // the open room under the last row, down to the footer, it means "at the end" (a line under
    // the last row says so). The list alone is only as tall as its rows.
    this.openEl.addEventListener('dragover', (event) => {
      if (this.carries()) event.preventDefault();
    });
    // The step in which the pointer comes onto another element is answered by `dragenter` alone (Chromium sends no
    // dragover with it), and a drop let go right then is refused unless that was taken too: the list takes it as it
    // takes a dragover. The rows are redrawn at every change (several times a second while a page loads), so the
    // pointer is often on a new row.
    this.openEl.addEventListener('dragenter', (event) => {
      if (this.carries()) event.preventDefault();
    });
    // The line is set on the way down to whatever is under the pointer, so that a row which keeps
    // the event to itself still takes the line away.
    this.openEl.addEventListener(
      'dragover',
      (event) => {
        const over = event.target as HTMLElement;
        // Among the bookmarks, the one mark they show says where the drop lands (a tab's mark the pointer passed is let go).
        const spot = this.bookmarkSpot(event);
        this.markBookmarkSpot(spot);
        if (spot) this.clearDropMarkers();
        // Not over a row or a block (they say where themselves), and not where a tab or a split would be pinned.
        const pins = Boolean(over.closest('.list.pinned')) && (this.dragging !== null || this.draggingSplit !== null);
        this.openEl.classList.toggle('drop-end', this.carries() && !spot && !over.closest(OWN_DROPS) && !pins);
      },
      true,
    );
    this.openEl.addEventListener('dragleave', (event) => {
      if (event.relatedTarget instanceof Node && this.openEl.contains(event.relatedTarget)) return;
      this.openEl.classList.remove('drop-end');
      this.markBookmarkSpot(null);
    });
    this.openEl.addEventListener('drop', dropAtEnd);
    // The strip: the spaces are discs in one row at the top of the sidebar,
    // each with the state of its sessions as a mark; the open one is the pill with its name.
    // Round is a space: an empty disc after the last one is where the next goes.
    this.addSpaceBtn = h(
      'button',
      {
        class: 'space-add add',
        title: 'New space',
        on: {
          click: (event) => void api.invoke('space:create', event.shiftKey ? { private: true } : {}).catch(this.actions.report),
          // A private space is offered where a space is made (its context menu), not only behind ⇧.
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('space:add-menu', { x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
        },
      },
      icon('plus', 11),
    );
    this.spacesEl = h('div', { class: 'spaces' });
    this.fleetEl = h('div', { class: 'fleet', attrs: { role: 'group', 'aria-label': 'Spaces' } }, this.spacesEl, this.addSpaceBtn);
    // More discs than fit: the strip scrolls sideways (a wheel that only turns up and down moves it too).
    this.spacesEl.addEventListener('scroll', () => this.settleStrip(false), { passive: true });
    this.spacesEl.addEventListener(
      'wheel',
      (event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) this.spacesEl.scrollLeft += event.deltaY;
      },
      { passive: true },
    );
    new ResizeObserver(() => this.settleStrip(true)).observe(this.spacesEl);
    // Everything under the strip is the open space's own: its favorites, its tabs, its bookmarks.
    this.pageEl = h('div', { class: 'space-page' }, this.favoritesEl, this.openEl);
    this.stageEl = h('div', { class: 'space-stage' }, this.pageEl);
    this.statusEl = h('div', { class: 'status-url' });
    this.downloadsEl = h('div', { class: 'downloads', hidden: true });
    this.downloadsEl.addEventListener('pointermove', () => (this.downloadsPointer = true));
    this.downloadsEl.addEventListener('pointerleave', () => {
      this.downloadsPointer = false;
      this.downloadsLeft();
    });
    this.downloadsEl.addEventListener('focusout', (event) => {
      if (!this.downloadsEl.contains(event.relatedTarget as Node | null)) this.downloadsLeft();
    });
    this.downloadsBtn = h('button', { class: 'iconbtn', title: 'Downloads', on: { click: () => this.toggleDownloads() } }, icon('download'));
    // The Dashboard's row, above the favorites: a banner with the app's planet in the middle, melting into a surface
    // of the space's colour; no word. "Dashboard" is the button's name and tooltip; a name the user gives (a
    // double-click or its menu's Rename…) stands in its top left corner.
    this.dashNameEl = h('span', { class: 'dash-name' });
    this.dashBtn = h(
      'button',
      {
        class: 'dash-open',
        type: 'button',
        attrs: { 'aria-pressed': 'false' },
        on: {
          // The second click of a double-click renames: the first has opened the dashboard, and it stays open.
          click: (event) => {
            if (event.detail > 1) return;
            // A press of the pointer may move the surface; a key, the menu or the palette never does (`dashMoves`).
            this.dashPressedAt = event.detail > 0 ? performance.now() : 0;
            this.actions.openDashboard();
          },
          // After the frames in which the first click hands the keyboard to the Launcher (two), or the field would lose it.
          dblclick: () => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => this.renameDashboard()))),
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('dashboard:context-menu', { x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
        },
      },
      dashBannerArt(),
      this.dashNameEl,
    );
    this.setDashboardName('');
    this.waitsToldBtn = h('button', {
      class: 'waits-told',
      type: 'button',
      hidden: true,
      attrs: { 'aria-expanded': 'false', 'aria-controls': 'home-told' },
      on: {
        click: () => this.setToldOpen(!this.toldOpen),
        // ↓ from the bell, once open: into the list, at the newest.
        keydown: (event) => {
          if (event.key !== 'ArrowDown' || !this.toldOpen) return;
          event.preventDefault();
          this.focusTold(this.toldList.firstElementChild as HTMLElement | null);
        },
      },
    });
    this.toldList = h('div', { class: 'told-list', on: { keydown: (event) => this.onToldKey(event), focusin: (event) => this.onToldFocus(event) } });
    // Under the list, quiet: read everything at once, or let it all go (the inbox lives as long as Mozel runs).
    this.toldReadAll = h('button', { class: 'btn sm ghost', type: 'button', hidden: true, on: { click: () => void api.invoke('inbox:read-all').catch(this.actions.report) } }, 'Mark All Read');
    this.toldClear = h('button', { class: 'btn sm ghost', type: 'button', on: { click: () => void api.invoke('inbox:clear').catch(this.actions.report) } }, 'Clear');
    this.toldEl = h(
      'div',
      { class: 'home-told', id: 'home-told', attrs: { role: 'region', 'aria-label': 'Notifications' } },
      h('div', { class: 'told-clip' }, h('div', { class: 'told-box' }, this.toldList, h('div', { class: 'told-foot' }, this.toldReadAll, this.toldClear))),
    );
    // Escape inside it closes it, and the keyboard goes back to the bell. Stopped here: an Escape that reaches the
    // document ends the lens, or closes a page that covers the window.
    this.toldEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.toldOpen) return;
      event.preventDefault();
      event.stopPropagation();
      this.setToldOpen(false);
      this.waitsToldBtn.focus();
    });
    // The bell and its list of what was told are not placed: the inbox in the right sidebar holds what waits. System
    // notices still come; nothing collects them here.
    const dashRow = h('div', { class: 'dash-row' }, this.dashBtn);
    keepBannerCentred(dashRow);
    this.homeWrap = h('div', { class: 'home-wrap' }, dashRow);
    void this.loadPresets();
    this.toastEl = h('div', { class: 'toast', hidden: true, attrs: { role: 'status', 'aria-live': 'polite' } });

    const resizer = h('div', { class: `sidebar-resizer${side === 'right' ? ' at-left' : ''}`, title: 'Drag to resize' });
    this.installResize(resizer);

    if (side === 'right') {
      this.inbox = new InboxView(store, { report: (err) => this.actions.report(err), listed: () => this.shown, counted: (count, conversations) => this.actions.waiting?.(count, conversations), openBot: (botId) => this.actions.openBotChat(botId) });
      this.inbox.whenMode((mode) => this.el.classList.toggle('inbox-mode', mode === 'inbox'));
      // The right sidebar: its fold button at its inner edge, as the left's stands at its own; the projects' list; under
      // it a + for a new task (the desk), where the left's + stands for new tabs. Its width is dragged at its left edge.
      const plusRight: HTMLButtonElement = h(
        'button',
        { class: 'newtab', type: 'button', title: 'New task: an agent at work on one of your projects, or a quick chat', attrs: { 'aria-label': 'New task' }, on: { click: () => this.actions.newTask() } },
        icon('plus'),
      );
      this.el = h(
        'aside',
        { class: 'sidebar sidebar-right', attrs: { 'aria-label': 'Projects' } },
        // Projects or Inbox: the same conversations, as the projects' rows or as cards of what waits. Its two signs stand
        // at the right end of the top row, beside nothing but the fold button, and the list starts right under that row.
        h('div', { class: 'titlebar' }, h('button', { class: 'iconbtn', title: 'Fold the projects away', on: { click: () => this.actions.toggleProjects() } }, icon('sidebar')), this.inbox.switchEl),
        // The words of an empty list stand under the search, where the eye is, not under a list that fills the column.
        h('div', { class: 'projects', id: 'right-projects', attrs: { role: 'tabpanel', 'aria-label': 'Projects' } }, this.pbTiles, this.prSearchRow, this.emptyNote, this.listEl, h('div', { class: 'newrow' }, plusRight)),
        this.inbox.el,
        resizer,
      );
      // Two fingers sideways switch between Projects and Inbox.
      this.inbox.swipeOn(this.el);
    } else this.el = h(
      'aside',
      { class: 'sidebar' },
      h('div', { class: 'titlebar' }, h('button', { class: 'iconbtn', title: 'Fold the sidebar away', on: { click: () => this.actions.toggleSidebar() } }, icon('sidebar'))),
      // Back, forward and reload, the address, its chips and the site's information are on the page's own bar
      // (components/stage.ts): they belong to the page, not to the list. The find bar stands there too (`placeFind`); it
      // is kept here while no page is shown.
      this.findBar,
      this.fleetEl,
      this.homeWrap,
      // Favorites are launchers: they stand at the top, where a visit starts. Under them the list: the projects, the
      // bookmarks, then everything else.
      this.stageEl,
      h(
        'div',
        { class: 'footer' },
        this.statusEl,
        this.downloadsEl,
        this.nowPlaying?.el ?? null,
        h(
          'div',
          { class: 'dock' },
          // Left to right: Settings, the archive, Downloads. The archive is History: the pages visited and, on its second
          // page, the tabs and quick chats archived. A terminal and a board are made from the + and a right-click.
          // What plays has a strip of its own right above (components/now-playing.ts).
          h('button', { class: 'iconbtn', title: 'Settings', on: { click: () => this.actions.togglePanel('settings') } }, icon('settings')),
          h('button', { class: 'iconbtn archive-btn', title: 'History', on: { click: () => this.actions.togglePanel('history') } }, icon('history')),
          this.downloadsBtn,
          h('span', { class: 'spacer' }),
        ),
      ),
      this.toastEl,
      resizer,
    );
    this.restoreWidth();
    this.holdPresses();
    if (side === 'right') this.installPinboardDrops();
    // While a tab, a split, a folder or a favorite is carried, a space with no bookmark yet shows where the first one goes
    // (the bookmarks' rule and an empty place under it): set a frame after the drag began, by a class, so that nothing is
    // drawn again under the drag (a row drawn anew while a drag begins loses it).
    this.el.addEventListener('dragstart', () => requestAnimationFrame(() => this.el.classList.toggle('carrying', this.carriesPage())));
    for (const name of ['dragend', 'drop'] as const) document.addEventListener(name, () => this.el.classList.remove('carrying'), true);
    // Every drag begins with no row of an order by hand carried: one whose own end was lost (its row drawn anew) is forgotten.
    document.addEventListener('dragstart', () => (this.orderDrag = null), true);
    // A right-click anywhere on the sidebar that is not a row, a tile or a field opens the menu of new things; on a
    // rule, its section's own items come first. A row, a tile, a disc and a folder's head keep their own menus (they
    // say so by taking the event first), a field its text's.
    // (The left's: the right sidebar's rows and folders keep their own menus; its room has none.)
    if (side === 'left') this.el.addEventListener('contextmenu', (event) => {
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || target.closest('input, textarea, [contenteditable="true"], .footer, .home-wrap, .fleet, .favorites')) return;
      event.preventDefault();
      const section = (target.closest<HTMLElement>('.side-rule')?.dataset['section'] ?? null) as SectionName | null;
      this.openNewMenu(event.clientX, event.clientY, section);
    });
    // Two fingers sideways on the sidebar go to the space beside the open one (the left's: the right is not a space's).
    if (side === 'left') this.el.addEventListener('wheel', (event) => this.onWheel(event), { passive: true });
    // See `render`: what is drawn again under a resting pointer takes its hovered look at once.
    this.el.addEventListener(
      'pointermove',
      (event) => {
        this.el.classList.remove('still');
        // What held while the pointer rested where it pressed (`favPressed`, `closedAtBookmark`) ends when it is elsewhere.
        const left = (place: DOMRect): boolean => event.clientX < place.left || event.clientX > place.right || event.clientY < place.top || event.clientY > place.bottom;
        if (this.favPressed && left(this.favPressed.place)) {
          this.favPressed = null;
          for (const tile of this.favoritesEl.querySelectorAll('.fav.pressed')) tile.classList.remove('pressed');
        }
        if (this.closedAtBookmark && left(this.closedAtBookmark.place)) this.closedAtBookmark = null;
      },
      { passive: true },
    );
  }

  /**
   * A press on something that can be pressed holds the redraws until it is let go (see `pressing`). Let go means the
   * button came up (its click has run by the next task), a drag began (the drag's own handlers take over), the window
   * lost the pointer, or two seconds passed (a press held that long is no click). What came meanwhile is drawn then.
   */
  private holdPresses(): void {
    const PRESSABLE = 'button, [role="button"], .item, .pane-cell, .panes-row, .bmk, .bmk-folder, .fav, .tab-group-head, .side-rule';
    const release = (): void => {
      if (!this.pressing) return;
      this.pressing = false;
      window.clearTimeout(this.pressCap);
      window.setTimeout(() => {
        if (this.pressing || this.heldState === null) return;
        this.heldState = null;
        this.render(this.store.state);
      }, 0);
    };
    this.el.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target as HTMLElement;
        if (event.button !== 0 || target.closest('input, textarea, [contenteditable="true"]') || !target.closest(PRESSABLE)) return;
        this.pressing = true;
        window.clearTimeout(this.pressCap);
        this.pressCap = window.setTimeout(release, 2000);
      },
      true,
    );
    for (const name of ['pointerup', 'pointercancel', 'dragstart'] as const) window.addEventListener(name, release, true);
    // The window's own blur only: an element's blur (the keyboard leaving a row at the press) is no release.
    window.addEventListener('blur', (event) => {
      if (event.target === window) release();
    });
  }

  // ----- public ---------------------------------------------------------------------

  render(state: UiState): void {
    // A press is down on a part of the list: what changed meanwhile is drawn once it is let go (`holdPresses`).
    if (this.pressing) {
      this.heldState = state;
      return;
    }
    const active = this.store.activeItem();
    if (!this.findBar.hidden && active?.id !== this.findItemId) this.hideFind();
    // Another space than the last render drew: its page is in place at once, or slides in when the pointer asked for it.
    const snap = state.snapshot;
    // A tab that loads steps a grain under its icon, unless more than three load at once (a restore, Open All): then
    // the icons are only dimmed, so that the list does not flicker all over.
    const loadingTabs = snap ? Object.values(snap.items).filter((one) => one.kind === 'web' && one.loading).length : 0;
    this.el.classList.toggle('many-loading', loadingTabs > 3);
    this.switched = this.side === 'left' && snap !== null && this.lastSpaceId !== null && snap.activeSpaceId !== this.lastSpaceId;
    const incoming = this.switched && snap && this.lastSpaceId ? this.slideFor(snap.spaces, this.lastSpaceId, snap.activeSpaceId) : 0;
    // A slide that is still under way ends where it is: what it brought in is no longer the open space.
    if (this.switched) this.stopSlide();
    if (incoming !== 0) this.leaveGhost();
    // A name that is being typed (a tab's, a folder's, a split's, a bookmark's) is drawn again
    // with its rows. Taking its field out makes the field lose the keyboard, which is not the
    // user leaving it: the rename goes on in the field that is drawn in its place, with what was
    // typed and where the caret was (the list is redrawn whenever a page loads or a session speaks).
    const typed = document.activeElement;
    const caret = typed instanceof HTMLInputElement && typed.classList.contains('rename') && this.el.contains(typed) ? { start: typed.selectionStart, end: typed.selectionEnd } : null;
    // The keyboard on a folder's head (a project's name, a folder's chevron) stays there when the head is drawn anew:
    // the key that folded it drew it again, and the next key would otherwise go nowhere.
    const onHead = typed instanceof HTMLElement && this.listEl.contains(typed) && typed.matches('.tab-group-head > .name, .tab-group-head > .lead') ? { group: typed.closest<HTMLElement>('.tab-group')?.dataset['group'] ?? '', part: typed.classList.contains('name') ? '.name' : '.lead' } : null;
    // The keyboard on a part inside the list (a tab's ×, a row's chip, a folder's head) is parked on the list itself
    // while the rows are drawn anew. Chromium puts a scroller back at its top when the element that holds the keyboard
    // is taken out of it together with the rows around it: a tab closed with its × (the button keeps the keyboard after
    // the press) sent the whole list back to its top. Held by the list itself, the keyboard leaves the scroller where it
    // is. A part that is drawn again (a rule's sign) gets the keyboard back after the redraw. Not a name being typed:
    // its field goes on in the one drawn in its place (above).
    const parked = !caret && typed instanceof HTMLElement && typed !== this.listEl && this.listEl.contains(typed) ? typed : null;
    // The lists are made anew at every change of any tab. A row or a tile that is made under a pointer that
    // rests on it would fade into its hovered look again each time (its ground, its close button: a blink at
    // every redraw, four times a second beside a page that keeps changing). Until the pointer moves, what is
    // drawn takes that look at once (styles: `.sidebar.still`).
    this.el.classList.add('still');
    this.redrawing = true;
    try {
      const quick = !this.switched && !caret && !onHead && this.frontOnly(state);
      if (parked && !quick) this.listEl.focus({ preventScroll: true });
      if (this.side === 'right') {
        if (!quick) this.renderProjects(state);
      } else {
        this.renderFavorites(state);
        if (!quick) this.renderItems(state);
        this.renderSpaces(state);
      }
    } finally {
      this.redrawing = false;
    }
    if (onHead && document.activeElement !== typed) this.listEl.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(onHead.group)}"] > .tab-group-head > ${onHead.part}`)?.focus({ preventScroll: true });
    else if (parked?.isConnected && document.activeElement === this.listEl) parked.focus({ preventScroll: true });
    if (caret) {
      const field = this.el.querySelector<HTMLInputElement>('input.rename');
      if (field && document.activeElement !== field) {
        field.focus({ preventScroll: true });
        field.setSelectionRange(caret.start, caret.end);
      }
    }
    // The right sidebar has none of what follows: no strip to slide, no downloads, no dock, no toast of its own.
    if (this.side === 'right') {
      this.lastSpaceId = state.snapshot?.activeSpaceId ?? null;
      return;
    }
    if (incoming !== 0) this.slideIn(incoming);
    this.renderDownloads(state);
    this.statusEl.textContent = state.hoverUrl;
    this.statusEl.title = state.hoverUrl;
    this.statusEl.classList.toggle('on', state.hoverUrl !== '');
    this.setDashInFront(state.panel === 'dashboard');
    this.drawWaits(state);
    const said = state.toast ? JSON.stringify([state.toast, state.toastUndo]) : '';
    if (said !== this.toastSaid) {
      this.toastSaid = said;
      this.toastEl.hidden = !state.toast;
      const undo = state.toastUndo;
      this.toastEl.replaceChildren(
        h('span', { class: 'toast-words' }, state.toast ?? ''),
        ...(undo && 'reveal' in undo
          ? [h('button', { class: 'toast-undo', type: 'button', on: { click: () => void api.invoke('chat:reveal', { id: undo.reveal }).catch(() => undefined) } }, IS_MAC ? 'Show in Finder' : 'Show in Folder')]
          : undo
            ? [h('button', { class: 'toast-undo', type: 'button', on: { click: () => ('threadId' in undo ? this.actions.undoSettle(undo.threadId) : 'pages' in undo ? this.actions.bringPagesBack(undo.pages) : 'unarchive' in undo ? this.unarchiveFromToast(undo.unarchive, undo.hostId, undo.all) : 'unarchiveMany' in undo ? undo.unarchiveMany.forEach((root) => this.unarchiveFromToast(root, null, false)) : this.actions.undoClose(undo.reopen)) } }, 'Undo')]
            : []),
      );
      if (state.toast) enter(this.toastEl, 0, 8);
    }
    this.lastSpaceId = state.snapshot?.activeSpaceId ?? null;
  }

  // ----- find in page ------------------------------------------------------------

  showFind(text?: string): void {
    const active = this.store.activeItem();
    if (active?.kind !== 'web' && active?.kind !== 'terminal' && active?.kind !== 'agent') return;
    this.findItemId = active.id;
    // Opened with words already (the palette found them): they are what is looked for.
    if (text !== undefined) this.findInput.value = text;
    this.findInput.placeholder = active.kind === 'terminal' ? 'Find in terminal' : active.kind === 'agent' ? 'Find in conversation' : 'Find in page';
    this.findBar.hidden = false;
    pop(this.findBar);
    this.findInput.focus();
    this.findInput.select();
    if (this.findInput.value) this.find(false);
  }

  /**
   * Where the find bar lives: in the sidebar, or, while that is folded, in the strip above the
   * stage (`host`), so that ⌘F does not have to unfold anything.
   */
  placeFind(host: HTMLElement | null): void {
    if (host) {
      if (this.findBar.parentElement !== host) host.appendChild(this.findBar);
    } else if (this.findBar.parentElement !== this.el) this.el.insertBefore(this.findBar, this.fleetEl);
  }

  hideFind(): void {
    if (this.findBar.hidden) return;
    this.findBar.hidden = true;
    if (this.findItemId) {
      // A terminal and a conversation are looked through by the page itself; a web page by the browser.
      if (this.findsHere(this.findItemId)) this.actions.terminalFindClear(this.findItemId);
      else void api.invoke('find:stop', { itemId: this.findItemId, action: 'keepSelection' }).catch(() => undefined);
    }
    this.findCount.textContent = '';
  }

  onFindResult(payload: { itemId: string; activeMatchOrdinal: number; matches: number }): void {
    if (payload.itemId !== this.findItemId || this.findBar.hidden) return;
    this.findCount.textContent = payload.matches === 0 ? 'No matches' : `${payload.activeMatchOrdinal} / ${payload.matches}`;
    this.findCount.classList.toggle('none', payload.matches === 0);
  }

  private findsHere(itemId: string): boolean {
    const kind = this.store.state.snapshot?.items[itemId]?.kind;
    return kind === 'terminal' || kind === 'agent';
  }

  private find(findNext: boolean, forward = true): void {
    if (!this.findItemId) return;
    const text = this.findInput.value;
    if (this.findsHere(this.findItemId)) {
      const result = this.actions.terminalFind(this.findItemId, text, forward, findNext);
      this.findCount.textContent = text === '' ? '' : result.matches === 0 ? 'No matches' : `${result.index} / ${result.matches}`;
      this.findCount.classList.toggle('none', result.matches === 0);
      return;
    }
    if (text === '') {
      void api.invoke('find:stop', { itemId: this.findItemId, action: 'clearSelection' }).catch(() => undefined);
      this.findCount.textContent = '';
      return;
    }
    void api.invoke('find:start', { itemId: this.findItemId, text, forward, findNext }).catch(this.actions.report);
  }

  // ----- favorites ---------------------------------------------------------------

  private installFavoritesDrop(): void {
    this.favoritesEl.addEventListener('dragover', (event) => {
      if (this.dragging || this.draggingSplit || this.draggingGroup || this.draggingBookmark) {
        event.preventDefault();
        this.favoritesEl.classList.add('drop');
      } else if (this.draggingFavorite && !(event.target as HTMLElement).closest('.fav')) {
        event.preventDefault();
      }
    });
    this.favoritesEl.addEventListener('dragleave', (event) => {
      if (!this.favoritesEl.contains(event.relatedTarget as Node)) this.favoritesEl.classList.remove('drop');
    });
    this.favoritesEl.addEventListener('drop', (event) => {
      this.favoritesEl.classList.remove('drop');
      // Dropping a page here moves it: it becomes a favorite and leaves the tab list. ⌥ copies.
      // A split or a folder stays open (its terminals and pages go on) and is bound to its tile.
      const copy = event.altKey;
      const done = (what: string) => this.actions.report(copy ? `${what} copied to Favorites` : `${what} moved to Favorites`);
      if (this.draggingBookmark) {
        event.preventDefault();
        this.bookmarkToFavorite(this.draggingBookmark, copy);
      } else if (this.draggingSplit) {
        event.preventDefault();
        const splitId = this.draggingSplit;
        this.cancelDrag();
        void api.invoke('split:favorite', { splitId }).catch(this.actions.report);
      } else if (this.draggingGroup) {
        event.preventDefault();
        const groupId = this.draggingGroup;
        this.cancelDrag();
        void api.invoke('group:favorite', { groupId }).catch(this.actions.report);
      } else if (this.dragging) {
        event.preventDefault();
        const itemId = this.dragging;
        const item = this.store.state.snapshot?.items[itemId];
        if (item?.kind === 'web' && item.url) {
          // The tab stays open and belongs to the tile from now on (⌥: a tile is made, the tab stays in the list).
          void api
            .invoke('favorite:add', { url: item.url, ...(copy ? {} : { itemId }) })
            .then(() => done('Page'))
            .catch(this.actions.report);
        } else this.actions.report('Only web pages, splits and folders can be favorites');
        this.actions.dragItem(null);
      } else if (this.draggingFavorite && !(event.target as HTMLElement).closest('.fav')) {
        event.preventDefault();
        this.actions.moveFavorite(this.draggingFavorite, (this.store.state.snapshot?.favorites.length ?? 1) - 1);
      }
    });
  }

  private renderFavorites(state: UiState): void {
    const favorites = state.snapshot?.favorites ?? [];
    // One more than the last drawing had, in the same space: the user just added it.
    const added = state.snapshot !== null && !this.switched && this.favoriteCount !== null && favorites.length === this.favoriteCount + 1;
    if (state.snapshot) this.favoriteCount = favorites.length;
    // Another space's tiles are other tiles: nothing glides from the old ones to them.
    const previous = this.switched ? new Map<string, number>() : snapshotPositions(this.favoritesEl, '.fav-cell', (el) => el.dataset['id'] ?? null);
    clear(this.favoritesEl);
    if (favorites.length === 0) {
      // No favorite yet: one empty tile with a star is where the first goes.
      this.favoritesEl.appendChild(h('div', { class: 'fav-empty', title: 'Favorites: drop a tab here' }, icon('star', 13)));
      this.favRemovedByKey = null;
      this.keepSliding();
      return;
    }
    // Two rows of six. With more, the twelfth tile stands for the rest and unfolds them.
    const folds = favorites.length > FAVORITES_FOLD;
    const shown = folds && !this.favoritesOpen ? FAVORITES_FOLD - 1 : favorites.length;
    favorites.slice(0, shown).forEach((favorite, index) => {
      // A page's own tab, when it is open: it is shown here, on the tile, and closed from here.
      const tab = favorite.split || favorite.folder ? undefined : this.tabOf({ favoriteId: favorite.id });
      // What a page's tab says on the tile (loading, asleep, sound); a quick chat says it by its figure.
      const page = tab?.kind === 'web' ? tab : undefined;
      // Open or not is the tile's own look: an open one is a key with a dot under it, a closed one an outline.
      const live = this.favoriteLive(favorite);
      const name = favorite.title || (favorite.split ? 'Split' : favorite.folder ? 'Folder' : displayHost(favorite.url));
      const tile: HTMLElement = h(
        'button',
        {
          // One kept in every space stands first, in every space at the same place.
          class: `fav${this.favoriteInFront(favorite) ? ' active' : ''}${favorite.spaceId === null ? ' every' : ''}${live ? ' live' : ''}${page?.loading ? ' loading' : ''}${page?.asleep ? ' asleep' : ''}${this.favPressed?.id === favorite.id ? ' pressed' : ''}`,
          // A page says its name; a split or a folder has a card instead (what it holds takes more than a line).
          ...(favorite.split || favorite.folder ? {} : { title: `${name}${favorite.spaceId === null ? ' · in every space' : ''}${page?.asleep ? ' · sleeping: reloads when shown' : ''}` }),
          dataset: { id: favorite.id },
          attrs: {
            draggable: 'true',
            // What the eye reads from the tile's look, a screen reader hears: whether it is open.
            'aria-label': favorite.split || favorite.folder ? `${name}, ${favorite.split ? `split of ${leaves(favorite.split.root).length}` : `folder of ${favorite.folder!.members.length}`}${live ? ', open' : ''}` : `${name}${live ? ', open' : ''}`,
          },
          on: {
            click: (event) => {
              this.hideFavoriteCard();
              // The cross that closes its tab stays away while the pointer rests where it pressed (styles: `.fav.pressed`).
              this.favPressed = { id: favorite.id, place: tile.getBoundingClientRect() };
              this.actions.openFavorite(favorite.id, withMod(event));
            },
            auxclick: (event) => {
              if (event.button === 1) this.actions.openFavorite(favorite.id, true);
            },
            contextmenu: (event) => {
              event.preventDefault();
              void api.invoke('favorite:context-menu', { id: favorite.id }).catch(this.actions.report);
            },
            dragstart: (event) => {
              this.draggingFavorite = favorite.id;
              tile.classList.add('dragging');
              event.dataTransfer?.setData('text/plain', favorite.url);
              // Its tab is open: the tile is that tab, and can be carried onto a page like a row (it then
              // stands beside that page, a tab of the list in a split).
              if (tab) this.actions.dragItem(tab.id);
            },
            dragend: () => {
              this.draggingFavorite = null;
              this.actions.dragItem(null);
              tile.classList.remove('dragging');
              for (const el of this.favoritesEl.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
            },
            dragover: (event) => {
              if (!this.draggingFavorite || this.draggingFavorite === favorite.id) return;
              event.preventDefault();
              const rect = tile.getBoundingClientRect();
              const after = event.clientX > rect.left + rect.width / 2;
              tile.classList.toggle('drop-after', after);
              tile.classList.toggle('drop-before', !after);
            },
            dragleave: () => tile.classList.remove('drop-before', 'drop-after'),
            drop: (event) => {
              if (!this.draggingFavorite || this.draggingFavorite === favorite.id) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = tile.getBoundingClientRect();
              const after = event.clientX > rect.left + rect.width / 2;
              const from = favorites.findIndex((f) => f.id === this.draggingFavorite);
              let to = index + (after ? 1 : 0);
              if (from !== -1 && from < to) to -= 1;
              this.actions.moveFavorite(this.draggingFavorite, to);
            },
          },
        },
        favorite.split
          ? h('span', { class: 'glyph split' }, layoutGlyph(this.liveSplitOf(favorite)?.root ?? favorite.split.root, 18, 14))
          : favorite.folder
            ? h('span', { class: 'glyph folder' }, folderGlyph(16))
            : ((named) => (named ? h('span', { class: 'glyph conv' }, conversationMark(named, state, 20)) : this.favoriteGlyph(favorite.favicon, favorite.title, favorite.url)))(conversationOfAddress(favorite.url)),
        // What its row among the tabs said, the tile says: that its page makes sound, and that it asks something.
        page && page.muted ? h('span', { class: 'fav-sound', attrs: { 'aria-hidden': 'true' } }, icon('mute', 9)) : null,
        tab && state.asking.includes(tab.id) ? h('span', { class: 'dot attention', title: 'Asks you something: open the tab to answer', attrs: { role: 'img', 'aria-label': 'Asks you something' } }) : null,
        // (Not a button of its own: the tile is one. With the keyboard the tab is closed like any tab, and the tile's menu says "Close Tab".)
        tab
          ? h(
              'span',
              {
                class: 'fav-close',
                // A quick chat kept here is archived, so that its tile brings it back; a page's tab is closed.
                title: tab.kind === 'agent' ? 'Archive' : 'Close tab',
                attrs: { 'aria-hidden': 'true' },
                on: {
                  click: (event) => {
                    event.stopPropagation();
                    // The tile turns closed under the pointer: its own ×, where this one stands, waits until the pointer has left.
                    this.favPressed = { id: favorite.id, place: tile.getBoundingClientRect() };
                    if (tab.kind === 'agent') void api.invoke('agent:settle', { itemId: tab.id }).catch(this.actions.report);
                    else this.actions.closeItem(tab.id);
                  },
                },
              },
              icon('x', 9),
            )
          : null,
      );
      // A closed favorite is taken out of Favorites from its tile, as an open one's tab is closed from it: a × where that
      // one's stands, a button of its own beside the tile (a button cannot hold one). It waits while the pointer rests where
      // a tab was closed from the tile (`favPressed`), so that a second press does not take the favorite away. The cell
      // holds both; it is what the grid places and what glides.
      const cell = h(
        'div',
        { class: 'fav-cell', dataset: { id: favorite.id } },
        tile,
        live
          ? null
          : h(
              'button',
              {
                class: 'fav-remove',
                type: 'button',
                title: 'Remove from Favorites',
                attrs: { 'aria-label': `Remove ${name} from Favorites` },
                on: {
                  click: (event) => {
                    // From the keyboard (Enter or Space: a click of no pointer) the keyboard stays in the row.
                    if (event.detail === 0) this.favRemovedByKey = { id: favorite.id, index };
                    this.hideFavoriteCard();
                    void api.invoke('favorite:remove', { id: favorite.id }).catch((err: unknown) => {
                      this.favRemovedByKey = null;
                      this.actions.report(err);
                    });
                  },
                },
              },
              icon('x', 9),
            ),
      );
      this.favoritesEl.appendChild(cell);
    });
    if (folds) {
      const fold = this.favoritesFoldTile();
      // Behind the fold: the tile that stands for the rest says when one of them is open, and when it is in front.
      const hidden = favorites.slice(shown);
      fold.classList.toggle('live', hidden.some((favorite) => this.favoriteLive(favorite)));
      fold.classList.toggle('active', hidden.some((favorite) => this.favoriteInFront(favorite)));
      this.favoritesEl.appendChild(fold);
      // A favorite that lands behind the fold is acknowledged where it went: the tile that stands
      // for it lights up for a moment (colour only; nothing after a key, as everywhere).
      if (added && !this.favoritesOpen && !keyboardDriven()) fold.animate([{ backgroundColor: 'var(--active-pill)', color: 'var(--fg-strong)' }, {}], { duration: 700, easing: 'ease-out' });
    }
    flipTo(this.favoritesEl, '.fav-cell', (el) => el.dataset['id'] ?? null, previous);
    // The tile taken out by the keyboard is gone: the keyboard goes to the tile in its place (or the last one).
    const removed = this.favRemovedByKey;
    if (removed && !favorites.some((favorite) => favorite.id === removed.id)) {
      this.favRemovedByKey = null;
      const tiles = this.favoritesEl.querySelectorAll<HTMLElement>('.fav, .fav-more');
      tiles[Math.min(removed.index, tiles.length - 1)]?.focus();
    }
    this.keepSliding();
    // The card of the tile under the pointer says what is true now (a pane was added, the split arranged).
    if (this.favCardFor) this.showFavoriteCard(this.favCardFor, true);
  }

  /** The last tile when there are more favorites than two rows hold: it unfolds the rest, or folds them again. */
  private favoritesFoldTile(): HTMLElement {
    const open = this.favoritesOpen;
    const says = open ? 'Show two rows of favorites' : 'Show every favorite';
    return h(
      'button',
      { class: `fav-more${open ? ' open' : ''}`, title: says, attrs: { 'aria-expanded': String(open), 'aria-label': says }, on: { click: () => this.setFavoritesOpen(!open) } },
      icon('chevron', 12),
    );
  }

  private setFavoritesOpen(open: boolean): void {
    this.favoritesOpen = open;
    void api.invoke('shell:set', { favoritesOpen: open }).catch(() => undefined);
    this.render(this.store.state);
  }

  private favoriteGlyph(favicon: string | null, title: string, url: string): Node {
    if (favicon) {
      const img = h('img', { attrs: { alt: '' } });
      img.src = favicon;
      return img;
    }
    const host = displayHost(url).replace(/^www\./, '');
    const letter = (title.trim()[0] ?? host[0] ?? '?').toUpperCase();
    return h('span', { class: 'glyph' }, letter);
  }

  // ----- items ------------------------------------------------------------------

  // ----- bookmarks (a section of the list, under the projects) ------------------------------

  /**
   * The bookmarks' section: a rule with the ribbon at its start, then the bookmarks and their folders in the list's
   * columns. The rule stands with no bookmark too, and a tab, a split, a folder or a favorite let go on it becomes
   * the first; while one is carried, its line says that it takes it. A press on the ribbon folds the section away:
   * its rule stays, with nothing under it. `shown` is false where the view leaves the bookmarks out (a focus, the
   * filter).
   */
  private drawBookmarks(state: UiState, shown: boolean): void {
    const bookmarks = state.snapshot?.bookmarks ?? [];
    const collapsed = new Set(state.snapshot?.collapsedFolders ?? []);
    const previous = this.switched ? new Map<string, number>() : snapshotPositions(this.bookmarksEl, '.bmk', (el) => el.dataset['id'] ?? null);
    // The rows go; the rule is kept (its button keeps the keyboard).
    for (const el of [...this.bookmarksEl.children]) if (el !== this.bookmarksHead) el.remove();
    this.bookmarksEl.hidden = !shown;
    const open = !this.folded('bookmarks');
    this.bookmarksEl.classList.toggle('open', open);
    this.bookmarksEl.classList.toggle('empty', bookmarks.length === 0);
    this.markRule(this.bookmarksHead, 'bookmarks', 'bookmarks');
    if (!shown || !open) return;
    const front = this.store.activeItem();
    const inFront = (bookmark: Bookmark): boolean => belongsTo(front, { bookmarkId: bookmark.id });
    // What a key folded or unfolded is in place at once (a key's change never animates).
    const glide = (): void => {
      if (!keyboardDriven()) flipTo(this.bookmarksEl, '.bmk', (el) => el.dataset['id'] ?? null, previous);
    };
    // Folder paths ("Work/Docs") become a tree in order of first appearance; a folder's own bookmarks come before its subfolders.
    interface FolderNode {
      path: string;
      entries: Array<Bookmark | FolderNode>;
      count: number;
    }
    const root: FolderNode = { path: '', entries: [], count: 0 };
    const nodes = new Map<string, FolderNode>([['', root]]);
    const nodeFor = (path: string): FolderNode => {
      const existing = nodes.get(path);
      if (existing) return existing;
      const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      const parent = nodeFor(parentPath);
      const node: FolderNode = { path, entries: [], count: 0 };
      parent.entries.push(node);
      nodes.set(path, node);
      return node;
    };
    for (const bookmark of bookmarks) {
      nodeFor(bookmark.folder ?? '').entries.push(bookmark);
      for (let p: string | null = bookmark.folder; p; p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : null) nodes.get(p)!.count += 1;
    }
    for (const pending of [...this.pendingFolders]) {
      if (nodes.has(pending) && nodes.get(pending)!.count > 0) this.pendingFolders.delete(pending);
      else nodeFor(pending);
    }
    if (this.editingFolder && !nodes.has(this.editingFolder)) nodeFor(this.editingFolder);
    /** A folded folder still shows the bookmarks inside it whose tabs are open, however deep. */
    const renderOpen = (node: FolderNode, depth: number): void => {
      for (const entry of node.entries) {
        if ('entries' in entry) renderOpen(entry, depth);
        else if (!entry.split && this.tabOf({ bookmarkId: entry.id })) this.bookmarksEl.appendChild(this.bookmarkRow(entry, inFront(entry), depth));
      }
    };
    const renderNode = (node: FolderNode, depth: number): void => {
      for (const entry of node.entries) {
        if ('entries' in entry) {
          const editingInside = this.editingFolder !== null && (this.editingFolder === entry.path || this.editingFolder.startsWith(`${entry.path}/`));
          const isCollapsed = collapsed.has(entry.path) && !editingInside;
          this.bookmarksEl.appendChild(this.bookmarkFolderRow(entry.path, isCollapsed, entry.count, depth));
          if (!isCollapsed) renderNode(entry, depth + 1);
          else renderOpen(entry, depth + 1);
        } else {
          this.bookmarksEl.appendChild(this.bookmarkRow(entry, inFront(entry), depth));
        }
      }
    };
    renderNode(root, 0);
    glide();
  }

  // ----- folding the list's sections ------------------------------------------

  /** Whether a section of the open space's list is folded away (kept per space by main, across a restart). */
  private folded(section: SectionName): boolean {
    if (this.side === 'right') return this.projectFolds.has(section);
    return this.store.activeSpace()?.folds.includes(section) ?? false;
  }

  /** The right sidebar's fold of a section (per window): kept by main with the chrome's shape, drawn at once. */
  private setProjectFold(section: SectionName, folded: boolean): void {
    if (folded) this.projectFolds.add(section);
    else this.projectFolds.delete(section);
    void api.invoke('shell:set', { projectFolds: SECTION_NAMES.filter((one) => this.projectFolds.has(one)) }).catch(() => undefined);
    this.render(this.store.state);
  }

  /** A section folded by a key: its rule's sign takes its new look at once (a key's change never animates). */
  private keyFold: SectionName | null = null;

  /** A press on a rule's sign: its section folds or unfolds; main keeps it for the space. */
  private toggleSection(section: SectionName): void {
    this.keyFold = keyboardDriven() ? section : null;
    if (this.side === 'right') return this.setProjectFold(section, !this.folded(section));
    const space = this.store.activeSpace();
    if (!space) return;
    void api.invoke('space:fold', { spaceId: space.id, section, folded: !this.folded(section) }).catch(this.actions.report);
  }

  /** A section that has to be seen (a bookmark being renamed, a folder being made) is unfolded first. */
  private unfold(section: SectionName): void {
    if (this.side === 'right') {
      if (this.folded(section)) this.setProjectFold(section, false);
      return;
    }
    const space = this.store.activeSpace();
    if (space && this.folded(section)) void api.invoke('space:fold', { spaceId: space.id, section, folded: false }).catch(this.actions.report);
  }

  /**
   * A rule as its section is now: open or folded (its sign's button says which, and what a press does), and how many its
   * section holds (shown while it is folded: what is out of sight; nothing for none).
   */
  private markRule(ruleEl: HTMLElement, section: SectionName, says: string, note = ''): void {
    const folded = this.folded(section);
    if (ruleEl.classList.contains('folded') !== folded && this.keyFold === section) {
      this.keyFold = null;
      ruleEl.classList.add('instant');
      requestAnimationFrame(() => requestAnimationFrame(() => ruleEl.classList.remove('instant')));
    }
    ruleEl.classList.toggle('folded', folded);
    ruleEl.classList.toggle('open', !folded);
    const sign = ruleEl.querySelector<HTMLElement>(':scope > .rule-sign')!;
    const label = `${folded ? 'Unfold' : 'Fold'} ${says}${note ? ` · ${note}` : ''}`;
    sign.setAttribute('aria-expanded', String(!folded));
    sign.setAttribute('aria-label', label);
    sign.title = label;
    sign.classList.toggle('open', !folded);
  }

  private bookmarkFolderRow(folder: string, isCollapsed: boolean, count: number, depth: number): HTMLElement {
    const segment = folder.includes('/') ? folder.slice(folder.lastIndexOf('/') + 1) : folder;
    const creating = this.editingFolder === folder && count === 0;
    const name =
      this.editingFolder === folder
        ? this.inlineRename(
            `folder:${folder}`,
            segment,
            (value) => {
              const parent = folder.includes('/') ? `${folder.slice(0, folder.lastIndexOf('/'))}/` : '';
              const path = `${parent}${value.replace(/\//g, '∕').trim()}`;
              if (creating || this.pendingFolders.has(folder)) {
                // The folder exists through its bookmarks: show it empty until the first drop lands in it.
                this.pendingFolders.delete(folder);
                this.pendingFolders.add(path);
                this.render(this.store.state);
              } else void api.invoke('bookmark:folder-rename', { folder, name: value }).catch(this.actions.report);
            },
            () => {
              this.editingFolder = null;
              if (creating) this.render(this.store.state);
            },
            'name',
            creating,
          )
        : h(
            'span',
            {
              class: 'name',
              on: {
                dblclick: (event) => {
                  event.stopPropagation();
                  window.clearTimeout(this.groupClickTimer);
                  this.editingFolder = folder;
                  this.render(this.store.state);
                },
              },
            },
            segment,
          );
    const row: HTMLElement = h(
      'div',
      {
        class: `bmk-folder${isCollapsed ? ' collapsed' : ''}`,
        dataset: { path: folder },
        attrs: { draggable: 'true' },
        style: { paddingLeft: `${9 + depth * BOOKMARK_STEP}px` },
        title: `${folder.replace(/\//g, ' › ')} · double-click to rename · drag into the tab list to open it there`,
        on: {
          click: (event) => {
            if ((event.target as HTMLElement).closest('input') || event.detail > 1) return;
            // A click on the name waits for a possible double-click (rename); the chevron and icon toggle at once.
            const toggle = () => void api.invoke('bookmark:folder-toggle', { folder }).catch(this.actions.report);
            if ((event.target as HTMLElement).closest('.name')) {
              window.clearTimeout(this.groupClickTimer);
              this.groupClickTimer = window.setTimeout(() => {
                if (this.editingFolder !== folder) toggle();
              }, 260);
            } else toggle();
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('bookmark:folder-menu', { folder, x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
          dragstart: (event) => {
            if ((event.target as HTMLElement).closest('input')) return event.preventDefault();
            this.draggingFolder = folder;
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `folder:${folder}`);
          },
          dragend: () => {
            this.draggingFolder = null;
            row.classList.remove('dragging');
            this.clearDropMarkers();
          },
        },
      },
      // Where a tab's icon stands: the folder. Pointed at, it is the chevron that folds it (as a folder of tabs).
      h('span', { class: `chev${isCollapsed ? '' : ' open'}` }, h('span', { class: 'ico' }, icon('folder', 13)), icon('chevron', 11)),
      name,
      h(
        'button',
        {
          class: 'iconbtn sm close',
          title: count === 0 ? 'Remove the folder' : 'Remove the folder and its bookmarks',
          on: {
            click: (event) => {
              event.stopPropagation();
              this.removeBookmarkFolder(folder, count);
            },
          },
        },
        icon('x', 12),
      ),
    );
    return row;
  }

  private bookmarkRow(bookmark: Bookmark, active: boolean, depth: number): HTMLElement {
    // Its own tab, when it is open: it is shown here, on this row, and closed from here.
    const tab = bookmark.split ? undefined : this.pageOf({ bookmarkId: bookmark.id });
    const title = bookmark.title || (bookmark.split ? 'Split' : displayHost(bookmark.url));
    const label =
      this.editingBookmark === bookmark.id
        ? this.inlineRename(`bookmark:${bookmark.id}`, title, (value) => void api.invoke('bookmark:update', { id: bookmark.id, title: value }).catch(this.actions.report), () => (this.editingBookmark = null))
        : h('span', { class: 'label' }, title);
    const row: HTMLElement = h(
      'div',
      {
        class: `bmk${active ? ' active' : ''}${tab ? ' live' : ''}${tab?.loading ? ' loading' : ''}${tab?.asleep ? ' asleep' : ''}`,
        style: { paddingLeft: `${9 + depth * BOOKMARK_STEP}px` },
        title: bookmark.split ? `Split · ${leaves(bookmark.split.root).map((slot) => slot.title || slot.kind).join(', ')}` : `${bookmark.url}${tab?.asleep ? ' · sleeping: reloads when shown' : ' · drag into the tab list to open it there'}`,
        dataset: { id: bookmark.id },
        attrs: { draggable: 'true' },
        on: {
          click: (event) => {
            if ((event.target as HTMLElement).closest('input, button')) return;
            // The list's keyboard goes on from here (a press of the pointer marks nothing).
            this.kbdKey = bookmark.id;
            if (event.detail > 0) this.cursorLive = false;
            void api.invoke('bookmark:open', { id: bookmark.id, background: withMod(event) }).catch(this.actions.report);
          },
          dblclick: (event) => {
            event.stopPropagation();
            this.editingBookmark = bookmark.id;
            this.render(this.store.state);
          },
          auxclick: (event) => {
            if (event.button === 1) void api.invoke('bookmark:open', { id: bookmark.id, background: true }).catch(this.actions.report);
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('bookmark:context-menu', { id: bookmark.id, x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
          dragstart: (event) => {
            if ((event.target as HTMLElement).closest('input')) return event.preventDefault();
            this.draggingBookmark = bookmark.id;
            event.dataTransfer?.setData('text/plain', bookmark.url);
            row.classList.add('dragging');
            // Its tab is open: carried onto a page, it stands beside that page (as a favorite's tile does).
            if (tab) this.actions.dragItem(tab.id);
          },
          dragend: () => {
            this.draggingBookmark = null;
            this.actions.dragItem(null);
            row.classList.remove('dragging');
            this.clearDropMarkers();
          },
        },
      },
      h('span', { class: 'ico' }, bookmark.split ? splitGlyph(bookmark.split.root, 14) : bookmark.favicon ? h('img', { attrs: { src: bookmark.favicon, alt: '' } }) : icon('bookmark', 13)),
      label,
      // What its row among the tabs said, this row says: sound (and the way to silence it), and that its page asks something.
      tab && tab.muted
        ? h(
            'button',
            { class: 'chip', title: tab.muted ? 'Unmute' : 'Mute', on: { click: (event) => { event.stopPropagation(); this.actions.toggleMute(tab.id, !tab.muted); } } },
            icon(tab.muted ? 'mute' : 'volume', 11),
          )
        : null,
      tab && this.store.state.asking.includes(tab.id) ? h('span', { class: 'dot attention', title: 'Asks you something: open the tab to answer', attrs: { role: 'img', 'aria-label': 'Asks you something' } }) : null,
      tab
        ? h(
            'button',
            {
              class: 'iconbtn sm close',
              title: 'Close tab',
              on: {
                click: (event) => {
                  event.stopPropagation();
                  // The row stays, and the button under the pointer is "Remove bookmark" a moment later: a second
                  // press meant for the tab must not take the bookmark. It answers again once the pointer has left.
                  this.closedAtBookmark = { id: bookmark.id, place: (event.currentTarget as HTMLElement).getBoundingClientRect() };
                  this.actions.closeItem(tab.id);
                },
              },
            },
            icon('x', 12),
          )
        : h('button', { class: 'iconbtn sm close', title: 'Remove bookmark', on: { click: (event) => { event.stopPropagation(); if (this.closedAtBookmark?.id === bookmark.id) return; void api.invoke('bookmark:remove', { id: bookmark.id }).catch(this.actions.report); } } }, icon('x', 12)),
    );
    // The line of a drop before or after it stands in as far as the row does: it says which folder the drop joins.
    row.style.setProperty('--bmk-depth', `${depth * BOOKMARK_STEP}px`);
    return row;
  }

  /** Folders made with the header button that hold nothing yet: shown with a count of 0 until a bookmark lands (folders exist through their bookmarks). */
  private pendingFolders = new Set<string>();

  /** The mark a drop among the bookmarks shows now (one at a time), and on what. */
  private bookmarkMark: { el: HTMLElement; as: BookmarkSpot['as'] } | null = null;

  /**
   * Where a drop at the pointer lands among the bookmarks, or null outside their part of the list (and for nothing that can
   * be a bookmark, a bookmark let go on itself, a folder let go inside itself). Their part runs from the top of their rule
   * down to whatever the list shows next: the rule and the room under the last row put it at the end of the top level (as
   * ⇧⌘D does), a folder's row into that folder, the upper or lower half of a bookmark's row before or after it in its
   * folder (the hairline under a row counts as its lower half). The folder and the place are read here together, once,
   * for both the mark while something is carried and the drop, so that a move is one request to main.
   */
  private bookmarkSpot(event: DragEvent): BookmarkSpot | null {
    if (!this.carries() || this.bookmarksEl.hidden || !this.listEl.contains(event.target as Node)) return null;
    const y = event.clientY;
    const head = this.bookmarksHead.getBoundingClientRect();
    let next = this.bookmarksEl.nextElementSibling;
    while (next && next.getClientRects().length === 0) next = next.nextElementSibling;
    const bottom = next ? next.getBoundingClientRect().top : this.bookmarksEl.getBoundingClientRect().bottom;
    if (y < head.top || y >= bottom) return null;
    const all = this.store.state.snapshot?.bookmarks ?? [];
    const carried = this.draggingFolder;
    const inCarried = (path: string | null): boolean => carried !== null && (path === carried || path?.startsWith(`${carried}/`) === true);
    if (y < head.bottom) return { folder: null, beforeId: null, mark: this.bookmarksHead, as: 'drop' };
    for (const row of this.bookmarksEl.querySelectorAll<HTMLElement>(':scope > .bmk, :scope > .bmk-folder')) {
      const box = row.getBoundingClientRect();
      if (y >= box.bottom + 1) continue;
      if (row.classList.contains('bmk-folder')) {
        const path = row.dataset['path'] ?? '';
        return inCarried(path) ? null : { folder: path, beforeId: null, mark: row, as: 'drop' };
      }
      const index = all.findIndex((b) => b.id === row.dataset['id']);
      const bookmark = all[index];
      if (!bookmark || bookmark.id === this.draggingBookmark || inCarried(bookmark.folder)) return null;
      if (y < box.top + box.height / 2) return { folder: bookmark.folder, beforeId: bookmark.id, mark: row, as: 'drop-before' };
      return { folder: bookmark.folder, beforeId: all[index + 1]?.id ?? null, mark: row, as: 'drop-after' };
    }
    return { folder: null, beforeId: null, mark: this.bookmarksEl, as: 'drop-end' };
  }

  /** Shows where a drop among the bookmarks would land (null: nowhere there). */
  private markBookmarkSpot(spot: BookmarkSpot | null): void {
    const was = this.bookmarkMark;
    if (spot && was && was.el === spot.mark && was.as === spot.as) return;
    was?.el.classList.remove(was.as);
    this.bookmarkMark = spot ? { el: spot.mark, as: spot.as } : null;
    spot?.mark.classList.add(spot.as);
  }

  /** What is carried, let go among the bookmarks at `spot`: one request to main says the folder and the place together. */
  private dropInBookmarks(spot: BookmarkSpot, copy: boolean): void {
    const { draggingFolder: folder, draggingBookmark: bookmarkId, draggingFavorite: favoriteId } = this;
    this.markBookmarkSpot(null);
    if (folder !== null) {
      this.cancelDrag();
      void api.invoke('bookmark:folder-place', { folder, into: spot.folder, beforeId: spot.beforeId }).catch(this.actions.report);
    } else if (bookmarkId) {
      this.cancelDrag();
      void api.invoke('bookmark:place', { id: bookmarkId, folder: spot.folder, beforeId: spot.beforeId }).catch(this.actions.report);
    } else if (favoriteId) this.favoriteToBookmark(favoriteId, spot.folder, copy, spot.beforeId);
    else this.saveToBookmarks(spot.folder, spot.beforeId ?? undefined, copy);
  }

  /** Saves what the sidebar is dragging as a bookmark. A move by default: the tab (or split, or folder) leaves the list; ⌥ copies. */
  private saveToBookmarks(folder: string | null, beforeId: string | undefined, copy: boolean): void {
    const position = beforeId ? { beforeId } : {};
    const done = (what: string) => this.actions.report(copy ? `${what} copied to Bookmarks` : `${what} moved to Bookmarks`);
    const groupId = this.draggingGroup;
    const splitId = this.draggingSplit;
    const itemId = this.dragging;
    this.cancelDrag();
    this.actions.dragItem(null);
    if (groupId) {
      // Main says what happened (how many were saved, what stays): a terminal in the folder is not closed for a bookmark it cannot be.
      void api.invoke('group:bookmark', { groupId, move: !copy }).catch(this.actions.report);
    } else if (splitId) {
      // Main closes only the pages it saved, and says what stays open (a terminal, a conversation).
      void api.invoke('split:bookmark', { splitId, folder, ...position, move: !copy }).catch(this.actions.report);
    } else if (itemId) {
      const item = this.store.state.snapshot?.items[itemId];
      if (item?.kind !== 'web' || !item.url) {
        this.actions.report('Only web pages can be bookmarked');
        return;
      }
      // The tab stays open and belongs to the bookmark from now on (⌥: a bookmark is made, the tab stays in the list).
      void api
        .invoke('bookmark:add', { url: item.url, title: item.title, folder, ...position, ...(copy ? {} : { itemId }) })
        .then(() => done('Page'))
        .catch(this.actions.report);
    }
  }

  /** A favorite tile dropped on the Bookmarks card becomes a bookmark (in `folder`); it leaves the grid unless ⌥ copies. */
  private favoriteToBookmark(favoriteId: string, folder: string | null, copy: boolean, beforeId: string | null): void {
    const favorite = this.store.state.snapshot?.favorites.find((f) => f.id === favoriteId);
    this.cancelDrag();
    if (!favorite) return;
    if (favorite.split) {
      this.actions.report('Saved splits move between Favorites and Bookmarks from their menus');
      return;
    }
    // Its open tab goes along to the bookmark, unless the favorite stays (⌥); it stands where it was let go.
    const tab = copy ? undefined : this.tabOf({ favoriteId });
    void api
      .invoke('bookmark:add', { url: favorite.url, title: favorite.title, folder, ...(beforeId ? { beforeId } : {}), ...(tab ? { itemId: tab.id } : {}) })
      .then(() => (copy ? undefined : api.invoke('favorite:remove', { id: favoriteId })))
      .then(() => this.actions.report(copy ? 'Favorite copied to Bookmarks' : 'Favorite moved to Bookmarks'))
      .catch(this.actions.report);
  }

  /** A bookmark row dropped on the Favorites grid becomes a tile; it leaves the card unless ⌥ copies. */
  private bookmarkToFavorite(bookmarkId: string, copy: boolean): void {
    const bookmark = this.store.state.snapshot?.bookmarks.find((b) => b.id === bookmarkId);
    this.cancelDrag();
    if (!bookmark) return;
    if (bookmark.split) {
      this.actions.report('Saved splits move between Favorites and Bookmarks from their menus');
      return;
    }
    const tab = copy ? undefined : this.tabOf({ bookmarkId });
    void api
      .invoke('favorite:add', { url: bookmark.url, title: bookmark.title, ...(tab ? { itemId: tab.id } : {}) })
      .then(() => (copy ? undefined : api.invoke('bookmark:remove', { id: bookmarkId })))
      .then(() => this.actions.report(copy ? 'Bookmark copied to Favorites' : 'Bookmark moved to Favorites'))
      .catch(this.actions.report);
  }

  /** A bookmark or favorite dropped into the tab list opens as a tab at that spot and leaves the library (⌥ keeps it). */
  private async landFromLibrary(anchor: string | null, after: boolean, place: { groupId: string | null; pinned: boolean }, copy: boolean): Promise<void> {
    const bookmarkId = this.draggingBookmark;
    const favoriteId = this.draggingFavorite;
    this.cancelDrag();
    try {
      const snap = this.store.state.snapshot;
      const favorite = favoriteId ? snap?.favorites.find((f) => f.id === favoriteId) : undefined;
      const wasSplit = Boolean(bookmarkId ? snap?.bookmarks.find((b) => b.id === bookmarkId)?.split : favorite?.split);
      const wasFolder = Boolean(favorite?.folder);
      const { itemId } = bookmarkId
        ? await api.invoke('bookmark:open', { id: bookmarkId, background: true })
        : await api.invoke('favorite:open', { id: favoriteId!, background: true });
      if (itemId) {
        // A saved split or folder lands as the block it is: its first tab alone would leave it.
        const now = await api.invoke('state:get');
        const space = now.spaces.find((s) => s.id === now.activeSpaceId);
        const split = space?.splits.find((sp) => sp.itemIds.includes(itemId));
        const folderId = wasFolder ? (split ? space?.groupOf[split.id] : space?.groupOf[itemId]) : undefined;
        if (folderId) await api.invoke('list:drop', { kind: 'group', id: folderId, anchor, after, groupId: null, pinned: false });
        else if (split && wasSplit) await api.invoke('list:drop', { kind: 'split', id: split.id, anchor, after, groupId: place.groupId, pinned: place.pinned });
        else await api.invoke('list:drop', { kind: 'item', id: itemId, anchor, after, groupId: place.groupId, pinned: place.pinned });
      }
      if (!copy) {
        if (bookmarkId) await api.invoke('bookmark:remove', { id: bookmarkId });
        else if (favoriteId) await api.invoke('favorite:remove', { id: favoriteId });
      }
      this.actions.report(copy ? 'Opened (kept in the library)' : 'Moved to the tabs');
    } catch (err) {
      this.actions.report(err);
    }
  }

  /**
   * A bookmark folder dropped into the tab list opens there as a folder of tabs: its bookmarks
   * as tabs, its saved splits as splits. A move, as for one bookmark: the folder leaves the
   * library unless ⌥ is held.
   */
  private async landFolderFromLibrary(anchor: string | null, after: boolean, copy: boolean): Promise<void> {
    const folder = this.draggingFolder;
    this.cancelDrag();
    if (folder === null) return;
    try {
      const { groupId } = await api.invoke('bookmark:folder-open', { folder, move: !copy });
      if (!groupId) {
        this.pendingFolders.delete(folder);
        this.actions.report('Nothing in this folder to open');
        this.render(this.store.state);
        return;
      }
      // Beside the row it was let go on, or at the end when it was let go in the open room under the tabs
      // (where the line said, not after the tab in front).
      await api.invoke('list:drop', { kind: 'group', id: groupId, anchor, after, groupId: null, pinned: false });
      this.actions.report(copy ? 'Opened (kept in the library)' : 'Moved to the tabs');
    } catch (err) {
      this.actions.report(err);
    }
  }

  /** The × of a bookmark folder: it goes with its bookmarks, asked first when it holds any. */
  private removeBookmarkFolder(folder: string, count: number): void {
    const remove = (): void => {
      this.pendingFolders.delete(folder);
      if (count === 0) return this.render(this.store.state);
      void api.invoke('bookmark:folder-remove', { folder }).catch(this.actions.report);
    };
    if (count === 0) return remove();
    const name = folder.slice(folder.lastIndexOf('/') + 1);
    const row = (): HTMLElement | null => this.bookmarksEl.querySelector<HTMLElement>(`.bmk-folder[data-path="${CSS.escape(folder)}"]`);
    void confirmed(destroyQuestion({ icon: 'folder', title: `Remove “${name}” and its ${count} ${count === 1 ? 'bookmark' : 'bookmarks'}?`, deed: count === 1 ? 'Remove 1 Bookmark' : `Remove ${count} Bookmarks` }), row).then((yes) => {
      if (yes) remove();
    });
  }

  // ----- favorites that are a split or a folder ------------------------

  /** The open split a favorite is bound to, in the open space. */
  private liveSplitOf(favorite: Favorite): Split | undefined {
    return favorite.split ? this.store.activeSpace()?.splits.find((sp) => sp.favoriteId === favorite.id) : undefined;
  }

  private liveGroupOf(favorite: Favorite): TabGroup | undefined {
    return favorite.folder ? this.store.activeSpace()?.groups.find((g) => g.favoriteId === favorite.id) : undefined;
  }

  /** `tabOf`: the open tab that belongs to a favorite or a bookmark, in the open space (shared/home.ts). */
  /** A page's tab at a bookmark or favorite (a bookmark keeps pages only). */
  private pageOf(home: Home): WebItem | undefined {
    const tab = this.tabOf(home);
    return tab?.kind === 'web' ? tab : undefined;
  }

  private tabOf(home: Home): HomedItem | undefined {
    const space = this.store.activeSpace();
    return space ? this.store.itemsOf(space).find((item): item is HomedItem => belongsTo(item, home)) : undefined;
  }

  /** Whether what a favorite stands for is open now (a page: the tab that belongs to it). */
  private favoriteLive(favorite: Favorite): boolean {
    return Boolean(this.liveSplitOf(favorite) ?? this.liveGroupOf(favorite) ?? (favorite.split || favorite.folder ? undefined : this.tabOf({ favoriteId: favorite.id })));
  }

  /** Whether what a favorite stands for is what is in front. */
  private favoriteInFront(favorite: Favorite): boolean {
    const space = this.store.activeSpace();
    const split = this.liveSplitOf(favorite);
    if (split) return space?.layout?.splitId === split.id;
    const group = this.liveGroupOf(favorite);
    if (group) return space?.activeItemId != null && this.folderOf(space.activeItemId) === group.id;
    return !favorite.split && !favorite.folder && belongsTo(this.store.activeItem(), { favoriteId: favorite.id });
  }

  /** The tiles are drawn again at every change: the card is asked for from the grid, which stays. */
  private installFavoriteCard(): void {
    const tileAt = (event: Event): HTMLElement | null => (event.target as HTMLElement).closest<HTMLElement>('.fav[data-id]');
    this.favoritesEl.addEventListener('mouseover', (event) => {
      const id = tileAt(event)?.dataset['id'] ?? null;
      const favorite = id ? this.store.state.snapshot?.favorites.find((f) => f.id === id) : undefined;
      this.favHover = favorite?.id ?? null;
      if (!favorite || (!favorite.split && !favorite.folder) || this.draggingFavorite) return this.hideFavoriteCard();
      if (this.favCardFor === favorite.id) return;
      if (this.favCardTimer) window.clearTimeout(this.favCardTimer);
      // The first card waits a moment, as a tooltip does; from one tile to the next it follows at once.
      this.favCardTimer = window.setTimeout(() => this.showFavoriteCard(favorite.id), this.favCard ? 0 : 350);
    });
    const away = (): void => {
      this.favHover = null;
      this.hideFavoriteCard();
    };
    this.favoritesEl.addEventListener('mouseleave', away);
    this.favoritesEl.addEventListener('dragstart', away);
  }

  /** What a favorite holds: a split as its panes in their places, a folder as its tabs. The open one when it is open, else what was saved. */
  private showFavoriteCard(favoriteId: string, again = false): void {
    const favorite = this.store.state.snapshot?.favorites.find((f) => f.id === favoriteId);
    this.hideFavoriteCard();
    if (!favorite || (!favorite.split && !favorite.folder) || this.favHover !== favoriteId) return;
    const items = this.store.state.snapshot?.items ?? {};
    type Shown = { icon: Node; title: string };
    const ofItem = (itemId: string): Shown | null => {
      const item = items[itemId];
      return item ? { icon: this.itemIcon(item), title: itemTitle(item) } : null;
    };
    const ofSlot = (slot: SceneSlot): Shown => ({
      icon: slotIcon(slot, 13),
      title: slot.title || (slot.kind === 'web' ? displayHost(slot.url) : slot.kind === 'terminal' ? 'Terminal' : 'Board'),
    });
    const paneBox = (shown: Shown | null): HTMLElement => h('div', { class: 'fc-pane' }, h('span', { class: 'fc-ico' }, shown?.icon ?? icon('globe', 12)), h('span', { class: 'fc-label' }, shown?.title ?? ''));
    /** A split as tiles in their places: each pane says what it is. */
    const diagram = <L>(root: Tree<L>, show: (leaf: L) => Shown | null): HTMLElement => {
      const box = h('div', { class: 'fav-card-split' });
      const build = (node: Tree<L>): HTMLElement => {
        if (node.kind === 'leaf') return paneBox(show(node.value));
        const part = h('div', { class: `fc-part ${node.direction}` }, build(node.a), build(node.b));
        (part.firstElementChild as HTMLElement).style.flex = `${node.ratio} 1 0`;
        (part.lastElementChild as HTMLElement).style.flex = `${1 - node.ratio} 1 0`;
        return part;
      };
      box.appendChild(build(root));
      return box;
    };
    const liveSplit = this.liveSplitOf(favorite);
    const liveGroup = this.liveGroupOf(favorite);
    const live = Boolean(liveSplit ?? liveGroup);
    let body: HTMLElement;
    let count: string;
    if (favorite.split) {
      body = liveSplit ? diagram(liveSplit.root, ofItem) : diagram(favorite.split.root, ofSlot);
      const n = liveSplit ? liveSplit.itemIds.length : leaves(favorite.split.root).length;
      count = `Split of ${n}`;
    } else {
      const space = this.store.activeSpace();
      const rows: Shown[] = [];
      if (liveGroup && space) {
        const seen = new Set<string>();
        for (const itemId of space.itemIds) {
          const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
          if ((split ? space.groupOf[split.id] : space.groupOf[itemId]) !== liveGroup.id) continue;
          if (split) {
            if (seen.has(split.id)) continue;
            seen.add(split.id);
            rows.push({ icon: layoutGlyph(split.root, 14, 11), title: `${split.name} · ${split.itemIds.length} panes` });
          } else {
            const shown = ofItem(itemId);
            if (shown) rows.push(shown);
          }
        }
      } else {
        for (const member of favorite.folder!.members) rows.push(member.kind === 'tab' ? ofSlot(member.slot) : { icon: layoutGlyph(member.split.root, 14, 11), title: `${member.split.name} · ${leaves(member.split.root).length} panes` });
      }
      const MOST = 7;
      body = h('div', { class: 'fav-card-list' }, ...rows.slice(0, MOST).map((row) => h('div', { class: 'fc-row' }, h('span', { class: 'fc-ico' }, row.icon), h('span', { class: 'fc-label' }, row.title))));
      if (rows.length > MOST) body.appendChild(h('div', { class: 'fc-row more' }, `and ${rows.length - MOST} more`));
      count = `Folder of ${rows.length}`;
    }
    const card = h(
      'div',
      { class: 'fav-card', attrs: { role: 'tooltip' } },
      h('div', { class: 'fc-head' }, h('b', {}, favorite.title || (favorite.split ? 'Split' : 'Folder')), h('span', { class: 'fc-sub' }, `${count}${live ? ' · open' : ''}${favorite.spaceId === null ? ' · in every space' : ''}`)),
      body,
    );
    this.el.appendChild(card);
    const side = this.el.getBoundingClientRect();
    const grid = this.favoritesEl.getBoundingClientRect();
    card.style.top = `${Math.min(grid.bottom - side.top + 4, Math.max(8, side.height - card.offsetHeight - 8))}px`;
    if (!again && !keyboardDriven()) enter(card, 0, 4);
    this.favCard = card;
    this.favCardFor = favoriteId;
  }

  private hideFavoriteCard(): void {
    if (this.favCardTimer) window.clearTimeout(this.favCardTimer);
    this.favCardTimer = null;
    this.favCard?.remove();
    this.favCard = null;
    this.favCardFor = null;
  }

  // ----- the patterns a split can be arranged in ---------------------------------------------

  private static readonly ARRANGE_SAYS: Record<ArrangePattern, string> = { columns: 'Columns', rows: 'Rows', grid: 'Grid', 'main-left': 'Main pane on the left', 'main-top': 'Main pane on top' };

  /** The patterns for this split's number of panes, each drawn as it will look, beside the split's row. */
  private showArrange(splitId: string): void {
    this.hideArrange();
    const split = this.store.activeSpace()?.splits.find((sp) => sp.id === splitId);
    if (!split) return;
    this.actions.hold('arrange');
    const slots = split.itemIds.map((_, index) => index);
    const now = arrangedAs(split.root);
    const pop = h('div', { class: 'arrange-pop', dataset: { split: splitId }, attrs: { role: 'group', 'aria-label': `Arrange the panes of ${split.name}` } });
    for (const pattern of arrangePatternsFor(split.itemIds.length)) {
      pop.appendChild(
        h(
          'button',
          {
            class: `pattern${pattern === now ? ' on' : ''}`,
            title: Sidebar.ARRANGE_SAYS[pattern],
            dataset: { pattern },
            attrs: { 'aria-label': Sidebar.ARRANGE_SAYS[pattern], 'aria-pressed': String(pattern === now) },
            on: {
              click: () => {
                void api.invoke('split:arrange', { splitId, pattern }).catch(this.actions.report);
                this.hideArrange();
              },
            },
          },
          layoutGlyph(arrange(slots, pattern)!, 30, 22, 2),
        ),
      );
    }
    pop.addEventListener('keydown', (event) => {
      const buttons = [...pop.querySelectorAll<HTMLElement>('button')];
      const at = buttons.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.hideArrange();
        this.el.querySelector<HTMLElement>(`.panes-row[data-split="${CSS.escape(splitId)}"] .panes-grip`)?.focus();
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        buttons[(at + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }
    });
    this.arrangePop = pop;
    this.el.appendChild(pop);
    this.el.querySelector<HTMLElement>(`.panes-row[data-split="${CSS.escape(splitId)}"] .panes-grip`)?.setAttribute('aria-expanded', 'true');
    // Under the split's row when there is room, else above it.
    const row = this.el.querySelector<HTMLElement>(`.panes-row[data-split="${CSS.escape(splitId)}"]`);
    const side = this.el.getBoundingClientRect();
    const anchor = row?.getBoundingClientRect() ?? side;
    const height = pop.getBoundingClientRect().height;
    const below = anchor.bottom + 4 + height <= side.bottom - 8;
    pop.style.top = `${Math.max(8, below ? anchor.bottom + 4 - side.top : anchor.top - 4 - height - side.top)}px`;
    if (!keyboardDriven()) enter(pop, 0, 4);
    (pop.querySelector<HTMLElement>('.pattern.on') ?? pop.querySelector<HTMLElement>('.pattern'))?.focus();
    window.setTimeout(() => document.addEventListener('pointerdown', this.onArrangeOutside, true), 0);
  }

  private hideArrange(): void {
    if (!this.arrangePop) return;
    for (const grip of this.el.querySelectorAll('.panes-grip[aria-expanded="true"]')) grip.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', this.onArrangeOutside, true);
    this.arrangePop.remove();
    this.arrangePop = null;
    this.actions.release('arrange');
  }

  private onArrangeOutside = (event: PointerEvent): void => {
    const target = event.target as HTMLElement;
    // The button that opened it closes it with its own click.
    if (target.closest?.('.panes-grip')) return;
    if (this.arrangePop && !this.arrangePop.contains(target)) this.hideArrange();
  };

  /**
   * The space's folders whose project no linked host knows (and that are not archived): drawn on the left as ordinary
   * folders with their tabs, their head offering Archive; a host switched on again that knows one takes it back to
   * the right.
   */
  private hostlessFolders(space: Space | null | undefined, state: UiState): Set<string> {
    const out = new Set<string>();
    this.offOnly = new Set();
    if (!space) return out;
    const marks = this.sectionMarks(state);
    const items = state.snapshot?.items ?? {};
    const retired = new Set(state.archiveArea.retired ?? []);
    const membersOf = (groupId: string): Item[] =>
      space.itemIds.flatMap((id) => {
        const split = space.splits.find((one) => one.itemIds.includes(id));
        const item = items[id];
        return item && space.groupOf[split ? split.id : id] === groupId ? [item] : [];
      });
    for (const group of space.groups) {
      if (group.root === null || group.tray !== undefined || !shownSections(group.root, this.knownBy(group.root, state), marks).includes(null)) continue;
      // Retired by the one-time tidy (only what the engine left, nothing to open): shown nowhere.
      if (retired.has(group.root)) {
        this.offOnly.add(group.root);
        continue;
      }
      // A folder that holds only conversations of a host switched off, and nothing in its tray, is shown nowhere: the
      // left draws no conversation, so it would stand empty. With its host back, it is the right's again.
      const members = membersOf(group.id);
      const trayHolds = space.groups.some((tray) => tray.tray === group.root && membersOf(tray.id).length > 0);
      if (!trayHolds && members.length > 0 && members.every((item) => item.kind === 'agent' && item.quick !== true && hostOfConversation(item.threadId) !== null)) {
        this.offOnly.add(group.root);
        continue;
      }
      out.add(group.id);
    }
    return out;
  }

  /** The roots of folders that hold only an off host's conversations: shown nowhere, not even as a tray. */
  private offOnly = new Set<string>();

  private renderItems(state: UiState): void {
    const space = this.store.activeSpace();
    // A tab that belongs to a favorite or a bookmark is shown there, not here a second time (shared/home.ts); a project's
    // tabs and every conversation stand in the right sidebar, never here.
    const hostless = this.hostlessFolders(space, state);
    // (A tab of one of Mozel's own helper asks, made before they were kept out, is no one's row here either.)
    const all: Item[] = (space ? this.store.itemsOf(space) : []).filter((item: Item) => !(item.kind === 'agent' && isHelperTitle(item.title)) && !atHome(item) && !ofProjects(item, space, hostless));
    const copies = duplicates(
      all.flatMap((item) => (item.kind === 'web' ? [{ id: item.id, url: item.url }] : [])),
      space?.activeItemId ?? null,
    );
    this.extraCopies = copies.extra;
    const everyFact = all.map((item) => this.factsOf(item, state, copies.all));
    const factsById = new Map(everyFact.map((one) => [one.id, one]));
    // The view first (shared/lens.ts): the filter, its chips and its actions work inside it.
    const lens = this.lensOf(space);
    // A tab that comes to the front behind the view ends the view (the focus on a project): nothing
    // the user opens vanishes, and a focus is the user's to enter, never entered by itself.
    const inFront = space?.activeItemId ?? null;
    const frontItem = inFront ? all.find((item) => item.id === inFront) : undefined;
    if (inFront !== this.lensFront) {
      const first = this.lensFront === null;
      this.lensFront = inFront;
      if (!first && lens && frontItem && !this.inLens(frontItem, lens, space)) this.setLens(null);
    }
    const lensed = all.filter((item) => this.inLens(item, lens, space));
    const facts = lensed.map((item) => factsById.get(item.id)!);
    const filtering = filterOn(this.filter);
    const shownIds = new Set(facts.filter((one) => matchesFilter(one, this.filter)).map((one) => one.id));
    const items = lensed.filter((item) => shownIds.has(item.id));
    // The broom on the ordinary section's rule closes what that section shows of the ordinary pages (the view and the
    // filter in force); a page in a project's folder is the project's.
    this.sweepIds = space ? items.filter((item) => isOrdinaryPage(item, space) && projectOf(item, space) === null).map((item) => item.id) : [];
    // The times an order by time reads: those of now, unless the pointer is over the list (a new tab takes its own).
    const live = state.snapshot?.lastActive ?? {};
    if (!this.overList) this.times = { ...live };
    else for (const [id, at] of Object.entries(live)) if (!(id in this.times)) this.times[id] = at;
    this.drawLensRow(space, all, factsById);
    this.drawChips(facts, filtering ? lensed.filter((item) => shownIds.has(item.id)) : []);
    const activeId = space?.activeItemId ?? null;
    const inLayout = new Set(space?.layout?.itemIds ?? []);
    const spaceChanged = this.lastSpaceId !== (state.snapshot?.activeSpaceId ?? null);
    if (spaceChanged) this.hidePreview();
    // Each space's list is where it was left: the one going is written down before its rows are drawn away.
    if (spaceChanged && this.lastSpaceId !== null && this.listKeeper) this.spacePlaces.set(this.lastSpaceId, { place: this.listKeeper.snapshot(), front: this.lastActiveId });
    // Where every row stood, before anything of the list is drawn again (the bookmarks too: rows under them glide).
    const previous = snapshotPositions(this.listEl, '.item, .panes-row', listKey);
    // The list's sections: the projects, the bookmarks, the pinned rows, then everything else, each under its rule,
    // each folded away by a press on its rule's sign (kept per space). A filter's or an arrangement's answer is what it
    // found: the bookmarks give way to it, and no section is folded away from it.
    const plain = filtering || this.byNeed;
    const foldedNow = (section: SectionName): boolean => !plain && this.folded(section);
    this.drawBookmarks(state, !plain && showsBookmarks(lens));

    const splitOf = (id: string): Split | undefined => space?.splits.find((sp) => sp.itemIds.includes(id));
    const pinned = items.filter((i) => i.pinned && !splitOf(i.id));
    const pinnedSplits = (space?.splits ?? []).filter((sp) => sp.pinned && sp.itemIds.some((id) => shownIds.has(id))).sort((a, b) => (space?.itemIds.indexOf(a.itemIds[0]!) ?? 0) - (space?.itemIds.indexOf(b.itemIds[0]!) ?? 0));
    const open = items.filter((i) => (!i.pinned || splitOf(i.id)) && !splitOf(i.id)?.pinned);
    const hasPinned = pinned.length > 0 || pinnedSplits.length > 0;
    this.pinnedEl.hidden = !hasPinned || foldedNow('pinned');
    this.pinRule.hidden = !hasPinned;
    this.markRule(this.pinRule, 'pinned', 'pinned tabs');
    clear(this.pinnedEl);
    if (!foldedNow('pinned')) {
      for (const item of pinned) this.pinnedEl.appendChild(this.itemRow(item, item.id === activeId, false, state));
      for (const split of pinnedSplits) this.pinnedEl.appendChild(this.splitBlock(split, activeId, state));
    }
    // The rows between the kept parts (the rules, the bookmarks, the pinned rows) are drawn anew.
    for (const el of [...this.listEl.children]) if (!this.keptInList().includes(el as HTMLElement)) el.remove();
    // A kept task that is a task now (picked up, or started from the desk): its row's figure colours in (`picked`).
    this.notePickups(state);
    const renderedGroups = new Set<string>();
    const renderedSplits = new Set<string>();
    /** Folder members in list order: standalone items and whole splits. */
    const entriesOf = (groupId: string): SidebarEntry[] => {
      const out: SidebarEntry[] = [];
      for (const item of open) {
        const split = splitOf(item.id);
        if (split) {
          if (space?.groupOf[split.id] === groupId && !out.some((e) => e.kind === 'split' && e.split.id === split.id)) out.push({ kind: 'split', split });
        } else if (space?.groupOf[item.id] === groupId) out.push({ kind: 'item', item });
      }
      return out;
    };
    // A project no linked host knows stands once, on the left: its folder holds what its tray held too, and it has no
    // tray row of its own (`drawTrays` leaves its root out). With its host back, the tray is a tray again.
    this.hostlessRoots = new Set();
    const merged = new Map<string, SidebarEntry[]>();
    for (const id of hostless) {
      const folder = space?.groups.find((group) => group.id === id);
      if (!folder?.root) continue;
      this.hostlessRoots.add(folder.root);
      for (const tray of (space?.groups ?? []).filter((group) => group.tray === folder.root)) {
        const entries = entriesOf(tray.id);
        renderedGroups.add(tray.id);
        for (const entry of entries) if (entry.kind === 'split') renderedSplits.add(entry.split.id);
        merged.set(id, [...(merged.get(id) ?? []), ...entries]);
      }
    }
    // The projects stand in the right sidebar (`renderProjects`): this is the browsing list, and a folder with a root is
    // drawn nowhere in it (its members were left out above), except the ones no linked host knows.
    const restRows: HTMLElement[] = [];
    const trayEntries = new Map<string, { group: TabGroup; entries: SidebarEntry[] }>();
    // The space's order (shared/list-order.ts): the list's top level in it, each shelf by itself; a folder and a split
    // keep their own order. By kind, each kind of the rest begins with its sign; the pages, first, stand under the rule's globe.
    const order = space?.order ?? 'arranged';
    const { walk, heads } = order === 'arranged' || this.byNeed || !space ? { walk: open, heads: new Map<string, { kind: MemberKind; count: number }>() } : this.ordered(open, order, space, factsById);
    if (this.byNeed) restRows.push(...this.drawByNeed(open, facts, splitOf, activeId, inLayout, state));
    // A view shows what belongs where it is: drawn as always, with its folders (shared/lens.ts).
    for (const item of this.byNeed ? [] : walk) {
      const head = heads.get(item.id);
      const split = splitOf(item.id);
      const memberId = split ? split.id : item.id;
      const groupId = space?.groupOf[memberId];
      const rows = restRows;
      if (head) rows.push(this.kindHead(head.kind));
      if (groupId && space) {
        if (renderedGroups.has(groupId)) continue;
        renderedGroups.add(groupId);
        const group = space.groups.find((g) => g.id === groupId);
        if (group) {
          const entries = entriesOf(groupId);
          for (const e of entries) if (e.kind === 'split') renderedSplits.add(e.split.id);
          // A project's tray stands under the trays' rule, in the projects' order (`drawTrays`), not among the rest.
          if (group.tray !== undefined) trayEntries.set(group.tray, { group, entries });
          else rows.push(this.tabGroup(group, [...entries, ...(merged.get(groupId) ?? [])], activeId, inLayout, state));
          continue;
        }
      }
      if (split) {
        if (renderedSplits.has(split.id)) continue;
        renderedSplits.add(split.id);
        rows.push(this.splitBlock(split, activeId, state));
        continue;
      }
      rows.push(this.itemRow(item, item.id === activeId, inLayout.has(item.id), state));
    }
    // Folders with no open tabs stay visible so tabs can be dropped into them; not while a filter shows only some tabs.
    // One of the user's own stands at the end of the rest (a project's is the right sidebar's).
    for (const group of plain ? [] : (space?.groups ?? []).filter((group) => (group.root === null || hostless.has(group.id)) && group.tray === undefined)) {
      if (renderedGroups.has(group.id)) continue;
      renderedGroups.add(group.id);
      restRows.push(this.tabGroup(group, merged.get(group.id) ?? [], activeId, inLayout, state));
    }
    const bookmarksShown = !this.bookmarksEl.hidden;
    // The ordinary section shows unless the list is focused on one project.
    const restShown = lens === null;
    if (filtering && items.length === 0) restRows.push(h('div', { class: 'filter-empty', attrs: { role: 'status' } }, 'No tab matches'));
    // Folded, a section keeps its rule and shows nothing under it.
    if (!foldedNow('browsing')) this.listEl.append(...restRows);
    const trayRows = this.drawTrays(state, space, lens, trayEntries, plain, activeId, inLayout);
    this.trayRule.before(...this.traysBefore);
    if (!foldedNow('trays')) this.trayRule.after(...trayRows);
    // The bookmarks' rule stands wherever the view shows the bookmarks, with none too (`drawBookmarks`); the pin's while
    // something is pinned; the ordinary section's wherever the view shows it. The projects' rule is the right sidebar's.
    this.projRule.hidden = true;
    this.restRule.hidden = !restShown;
    this.markRule(this.restRule, 'browsing', 'the other tabs');
    this.drawRestTools(space);
    // The first rule keeps close to the search row above it (the others have room above them: a section ends there).
    const firstRule = [...this.leftHostRules.values(), this.trayRule, bookmarksShown ? this.bookmarksHead : null, this.pinRule, this.restRule].find((one) => one !== null && !one.hidden) ?? null;
    for (const one of this.listEl.querySelectorAll('.side-rule.lead')) one.classList.remove('lead');
    firstRule?.classList.add('lead');

    // Another space's rows are other rows: nothing glides to them and nothing rises in. They are
    // in place at once (⌥⌘→, hundreds of times a day, reaches the page as a command of the menu,
    // not as a key); the page as a whole slides in when the pointer asked for it on the strip.
    // Nor after a key the page saw (a folder or a split opened or closed from the list, a filter
    // typed): what a key changed is in place at once.
    if (!spaceChanged && !keyboardDriven()) flipTo(this.listEl, '.item, .panes-row', listKey, previous);
    this.keepPreview();
    // The mark of what is in front: its row, the cell of its pane in a split's row, or its bookmark's row.
    const at = CSS.escape(activeId ?? '');
    const activeRow = this.listEl.querySelector<HTMLElement>(`.item[data-id="${at}"], .pane-cell[data-id="${at}"]`) ?? this.bookmarksEl.querySelector<HTMLElement>('.bmk.active');
    // A page in front inside a folded folder is marked on the folder's head.
    const front = activeRow ?? this.listEl.querySelector<HTMLElement>('.ptray-day.holds-front, .tab-group-head.holds-front');
    // Inside a folded section, its rule's sign says that what is in front is there.
    const frontItemNow = activeId ? all.find((item) => item.id === activeId) : undefined;
    const inTray = frontItemNow !== undefined && space !== null && space !== undefined && space.groups.some((group) => group.tray !== undefined && group.id === space.groupOf[splitOf(frontItemNow.id)?.id ?? frontItemNow.id]);
    const holder = front || !frontItemNow ? null : inTray ? this.trayRule : frontItemNow.pinned && !splitOf(frontItemNow.id) ? this.pinRule : this.restRule;
    for (const one of [this.trayRule, this.pinRule, this.restRule]) one.classList.toggle('holds-front', one === holder && one.classList.contains('folded'));
    const atBookmark = this.store.activeItem();
    this.bookmarksHead.classList.toggle('holds-front', atBookmark?.kind === 'web' && atBookmark.bookmarkId !== null && atBookmark.bookmarkId !== undefined && this.bookmarksHead.classList.contains('folded'));
    placeIndicator(this.indicator, front, spaceChanged || previous.size === 0 || keyboardDriven());
    this.indicatorAt = front;
    // Another item came to the front (a key, a command, a link that opened a tab, a choice made
    // while the sidebar was folded): the cursor goes with it, and its row comes into sight.
    // A space shown again: its list where it was left (a space not seen yet, at its top), and its row in front brought
    // into sight only if another tab came to the front there meanwhile.
    const left = spaceChanged ? this.spacePlaces.get(state.snapshot?.activeSpaceId ?? '') : undefined;
    if (spaceChanged && this.listKeeper) this.listKeeper.use(left?.place ?? null);
    const frontMoved = left ? activeId !== left.front : activeId !== this.lastActiveId;
    // The space before may still have been keeping its own row in sight: that ends with it.
    if (spaceChanged && !frontMoved) this.followUntil = 0;
    const laidOut = this.listEl.getClientRects().length > 0;
    if (frontMoved || (laidOut && !this.wasLaidOut)) {
      if (this.kbdKey !== null && activeId !== null && activeId !== this.lastActiveId) this.kbdKey = activeId;
      // For a moment the list keeps to that row, should its box still change its size or rows
      // still be added above it.
      this.followUntil = performance.now() + FOLLOW_MS;
      requestAnimationFrame(() => this.followActive());
    }
    this.followActive();
    this.lastActiveId = activeId;
    this.wasLaidOut = laidOut;
    this.applyCursor();
  }


  /**
   * The projects' trays: under the tray's rule above the bookmarks, one tray per project the right sidebar knows (its
   * name and its picture), holding what the project's agents made and what is kept for it. A tray with something in it
   * always shows; the empty ones wait behind the rule's "more" sign, a press away (a dozen empty rows would push the
   * pages down). A tray whose project left the list keeps showing while it holds something: nothing kept goes out of
   * sight. Each space has its own trays, as it has its bookmarks. Returns the rows to stand after the rule.
   */
  private drawTrays(state: UiState, space: Space | null | undefined, lens: SpaceLens | null, filled: Map<string, { group: TabGroup; entries: SidebarEntry[] }>, plain: boolean, activeId: string | null, inLayout: Set<string>): HTMLElement[] {
    clear(this.trayTools);
    const snap = state.snapshot;
    this.traysBefore = [];
    for (const one of this.leftHostRules.values()) one.hidden = true;
    if (!space || lens !== null) {
      this.trayRule.hidden = true;
      return [];
    }
    // A tray is the folder's: it goes when its project stands in no section of the right sidebar any more.
    const marks = this.sectionMarks(state);
    const projects = new Map<string, string>();
    for (const one of (snap?.spaces ?? []).filter((each) => !each.private || each.id === space.id))
      for (const group of one.groups) if (group.root !== null && !projects.has(group.root) && !this.hostlessRoots.has(group.root) && !this.offOnly.has(group.root) && shownSections(group.root, this.knownBy(group.root, state), marks).length > 0) projects.set(group.root, group.name);
    const held = new Map([...filled].map(([root, one]) => [root, { name: one.group.name, count: one.entries.length }]));
    const shown = traysShown([...projects].map(([root, name]) => ({ root, name })), held, { all: this.traysAll, filtering: plain });
    const empty = shown.empty;
    const rows = shown.rows.map((row) => {
      const kept = filled.get(row.root);
      if (kept && row.held > 0) return this.trayBlock(row.root, row.name, kept.group, kept.entries, activeId, inLayout, state);
      const own = space.groups.find((group) => group.tray === row.root);
      return own ? this.trayBlock(row.root, row.name, own, [], activeId, inLayout, state) : this.emptyTray(row.root, row.name, space, state);
    });
    this.trayRule.hidden = (projects.size === 0 && rows.length === 0) || (plain && rows.length === 0);
    this.markRule(this.trayRule, 'trays', 'the projects’ trays: what their agents made and what is kept for them');
    // Under their hosts: each linked host that has a project here gets its line with its mark in the middle, its trays
    // under it (a folder two hosts know stands under the first, in the hosts' order). A host that is not linked has no
    // line, and there is no line for "no host": the trays of folders no linked host knows stand under the trays' own
    // rule after the hosts' lines, that rule shown only while one of them is shown. Each line folds its trays for the
    // space.
    const hostOfRoot = (root: string): AgentHostId | null => this.knownBy(root, state)[0] ?? null;
    const owners = new Set([...projects.keys()].map(hostOfRoot));
    const byHost = !this.trayRule.hidden && [...owners].some((one) => one !== null);
    let out = rows;
    if (byHost) {
      const cards = state.hosts.filter((card) => card.enabled);
      for (const card of cards.filter((one) => owners.has(one.hostId))) {
        const line = this.leftHostRule(card.hostId, card);
        line.hidden = false;
        this.traysBefore.push(line);
        const section = hostSection(card.hostId);
        this.markRule(line, section, `${card.name}’s trays`, Sidebar.hostNote(card));
        if (!this.folded(section)) this.traysBefore.push(...rows.filter((row) => hostOfRoot(row.dataset['tray'] ?? '') === card.hostId));
      }
      out = rows.filter((row) => hostOfRoot(row.dataset['tray'] ?? '') === null);
      this.trayRule.hidden = out.length === 0;
      // The trays' tools stand at the right end of the first line.
      this.traysBefore[0]!.querySelector(':scope > .chapter-right')!.append(this.trayTools);
    } else if (this.trayTools.parentElement !== this.trayRule) this.trayRule.append(this.trayTools);
    if (empty > 0 && (byHost || !this.folded('trays'))) {
      const says = this.traysAll ? 'Show only the trays that hold something' : `Show the ${empty} empty ${empty === 1 ? 'tray' : 'trays'}, to drop a page into one`;
      this.trayTools.append(
        h(
          'button',
          {
            class: `iconbtn sm ptray-more${this.traysAll ? ' on' : ''}`,
            type: 'button',
            title: says,
            attrs: { 'aria-label': says, 'aria-pressed': String(this.traysAll) },
            on: {
              click: (event) => {
                event.stopPropagation();
                this.traysAll = !this.traysAll;
                this.render(this.store.state);
              },
            },
          },
          // A sign, not a number (no counts in the sidebar); the tooltip says how many.
          icon('more', 12),
        ),
      );
    }
    return out;
  }

  /** A host's line above its trays on the left, like the right sidebar's head: its mark in the middle. */
  private leftHostRule(key: AgentHostId, card: AgentHostCard): HTMLElement {
    let rule = this.leftHostRules.get(key);
    if (!rule) {
      const sign = h('span', { class: 'host-sign' }, h('img', { class: 'host-mark', hidden: true, attrs: { alt: '', width: '14', height: '14', draggable: 'false' } }), h('span', { class: 'host-fallback' }, projectGlyph(12)));
      rule = this.makeRule(hostSection(key), 'left-host', sign);
      Sidebar.chapter(rule);
      rule.dataset['host'] = key;
      this.leftHostRules.set(key, rule);
    }
    if (rule.title !== card.name) rule.title = card.name;
    const img = rule.querySelector<HTMLImageElement>('.host-mark')!;
    const fallback = rule.querySelector<HTMLElement>('.host-fallback')!;
    if (card.mark && img.getAttribute('src') !== card.mark) img.src = card.mark;
    img.hidden = !card.mark;
    fallback.hidden = !!card.mark;
    rule.classList.toggle('away', card.kind !== 'connected');
    return rule;
  }

  /** A tray that is a folder of the space: drawn as a folder, with its project's name and picture. */
  private trayBlock(root: string, name: string, group: TabGroup, entries: SidebarEntry[], activeId: string | null, inLayout: Set<string>, state: UiState): HTMLElement {
    const block = this.tabGroup({ ...group, name }, entries, activeId, inLayout, state);
    block.classList.add('ptray');
    block.dataset['tray'] = root;
    return block;
  }

  /**
   * A project's tray the space has no folder for yet: its head only, quiet, which takes a dropped tab or split (main makes
   * the folder and puts it in, in one step: `tray:add`).
   */
  private emptyTray(root: string, name: string, space: Space, state: UiState): HTMLElement {
    const head = h(
      'div',
      { class: 'group-head tab-group-head ptray-head', attrs: { title: `${name}: what its agents make lands here. Drop a page to keep it here` } },
      h('span', { class: 'iconbtn sm chev lead ptray-ico', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'ico' }, projectMarkOf(state.projectIcons, root, 14))),
      h('span', { class: 'name' }, name),
    );
    const block = h('div', { class: 'group tab-group empty collapsed ptray ptray-virtual', dataset: { tray: root } }, head);
    const carried = (): string | null => this.draggingSplit ?? this.dragging;
    block.addEventListener('dragover', (event) => {
      if (!carried()) return;
      event.preventDefault();
      event.stopPropagation();
      head.classList.add('drop');
    });
    block.addEventListener('dragleave', (event) => {
      if (!block.contains(event.relatedTarget as Node | null)) head.classList.remove('drop');
    });
    block.addEventListener('drop', (event) => {
      const id = carried();
      head.classList.remove('drop');
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.dragging) this.actions.dragItem(null);
      void api.invoke('tray:add', { itemId: id, root, spaceId: space.id }).catch(this.actions.report);
    });
    return block;
  }

  /**
   * `renderProjects` draws the right sidebar's list: the projects of every space, the same whichever space is in
   * front. One folder per project (its root), drawn from the first space that has one (its name, its fold, its menus
   * are that folder's) with the members of every space's folder of it; under each host's mark the projects it knows
   * with its conversations, under the cube the rest and the conversations that stand in no folder. Nothing of a
   * space's own (its pages, its bookmarks, its pinned rows) is here. A private space's projects show only while it is
   * the space in front.
   */
  /** What the right sidebar last told main it lists (`picker:rows`). */
  private rowsTold = '';
  /** The last set of `shown`, to tell the Inbox only when it changed. */
  private shownSig = '';
  /** The conversations the right sidebar lists as rows of their own: the strip and the picker name these only. */
  listed: ReadonlySet<string> | null = null;
  /**
   * The conversations that have a row in the right sidebar: those listed, and a helper below its lead while it has a
   * row of its own (it asks). What waits among these is what the hosts' counts and the Inbox count.
   */
  shown: ReadonlySet<string> | null = null;

  private renderProjects(state: UiState): void {
    const snap = state.snapshot;
    const activeSpace = this.store.activeSpace();
    const activeId = activeSpace?.activeItemId ?? null;
    const inLayout = new Set(activeSpace?.layout?.itemIds ?? []);
    const spaces = (snap?.spaces ?? []).filter((space) => !space.private || space.id === activeSpace?.id);
    type Home = { space: Space; group: TabGroup };
    const projects = new Map<string, { lead: TabGroup; homes: Home[] }>();
    // What the pinboard keeps leaves the lists below: its projects' folders and its conversations.
    const board = snap?.pinboard ?? [];
    this.pbBoard = board;
    // The right's search (its own words, `this.filter.text`): a project's folder whose name matches shows whole; else only its
    // rows that match, and none when none does. Rows match by what the left's search found them by (`factsOf`).
    const tokens = this.filter.text.toLowerCase().split(/\s+/).filter(Boolean);
    const searching = tokens.length > 0;
    const hit = (words: readonly string[]): boolean => tokens.every((token) => words.some((word) => word.toLowerCase().includes(token)));
    const tail = (root: string | null): string => (root ?? '').split('/').filter(Boolean).slice(-2).join('/');
    const itemHit = (item: Item): boolean => hit(this.factsOf(item, state, new Set()).words);
    const sift = (group: TabGroup, entries: SidebarEntry[]): SidebarEntry[] | null => {
      if (!searching || hit([group.name, tail(group.root)])) return entries;
      const kept = entries.filter((entry) => (entry.kind === 'item' ? itemHit(entry.item) : hit([entry.split.name]) || entry.split.itemIds.some((id) => { const one = snap?.items[id]; return one !== undefined && itemHit(one); })));
      return kept.length > 0 ? kept : null;
    };
    this.drawProjectSearch();
    const onBoard = { roots: new Set(board.flatMap((entry) => (entry.ref.kind === 'project' ? [entry.ref.root] : []))), threads: new Set(board.flatMap((entry) => (entry.ref.kind === 'conversation' ? [entry.ref.threadId] : []))) };
    // An archived project stands in the Archived at the bottom, not in the list: Mozel's mark at once, a host's when
    // its list says so. Each in its own section: archived under one host, it stays under the others.
    const marks = this.sectionMarks(state);
    const archived = new Set(marks.map((one) => one.root));
    for (const space of spaces) {
      for (const group of space.groups) {
        if (group.root === null || shownSections(group.root, this.knownBy(group.root, state), marks).length === 0) continue;
        const have = projects.get(group.root);
        if (have) have.homes.push({ space, group });
        else projects.set(group.root, { lead: group, homes: [{ space, group }] });
      }
    }
    /** A project's members, each space's folder in its order: tabs and whole splits; what belongs to a favorite or a bookmark is shown there. */
    const entriesOf = (homes: Home[]): SidebarEntry[] => {
      const out: SidebarEntry[] = [];
      for (const { space, group } of homes) {
        const splitsSeen = new Set<string>();
        for (const id of space.itemIds) {
          const item = snap?.items[id];
          if (!item || atHome(item)) continue;
          const split = space.splits.find((sp) => sp.itemIds.includes(id));
          if (split) {
            if (space.groupOf[split.id] === group.id && !splitsSeen.has(split.id)) {
              splitsSeen.add(split.id);
              out.push({ kind: 'split', split });
            }
          } else if (space.groupOf[id] === group.id) out.push({ kind: 'item', item });
        }
      }
      // A conversation on the pinboard (a tile, or a pinned row: T3 Code's pin follows there) stands only there. Another
      // pinned tab of a project (a page, a terminal) stands first in its folder.
      // (Nor is one of Mozel's own helper asks anyone's row: plumbing, never the user's conversation.)
      const kept = out.filter((entry) => !(entry.kind === 'item' && entry.item.kind === 'agent' && (onBoard.threads.has(entry.item.threadId) || isHelperTitle(entry.item.title))));
      const pinned = (entry: SidebarEntry): boolean => (entry.kind === 'item' ? entry.item.pinned && entry.item.kind !== 'agent' : entry.split.pinned);
      return [...kept.filter(pinned), ...kept.filter((entry) => !pinned(entry))];
    };
    // A conversation in no project's folder (its folder dissolved) is a project's thing still: under the cube, by
    // itself. One of an Orca bot's chats stands under its bot instead, and nowhere else.
    const loose: Item[] = [];
    const botChatOwner = botChatOwners(state.orcaBots);
    const botChatItems: Item[] = [];
    for (const space of spaces) {
      for (const id of space.itemIds) {
        const item = snap?.items[id];
        // (A quick chat stands on the left, among the tabs.)
        if (item && item.kind === 'agent' && item.quick !== true && !isHelperTitle(item.title) && !onBoard.threads.has(item.threadId) && !atHome(item) && projectOf(item, space) === null) (botChatOwner.has((item as AgentItem).threadId) ? botChatItems : loose).push(item);
      }
    }
    this.notePickups(state);
    // Where every row stood, before anything of the list is drawn again.
    const previous = snapshotPositions(this.listEl, RIGHT_FLIP, listKey);
    this.orderLists.clear();
    for (const el of [...this.listEl.children]) if (!this.keptInList().includes(el as HTMLElement)) el.remove();
    this.drawPinboard(state, board, projects, entriesOf, activeId, inLayout, { sift, hit, itemHit, searching });
    // The hosts of conversations that are on: each has a section above the cube's, under its mark, holding the projects
    // it knows (its card's roots, and any folder with a conversation of its) with its own conversations in them. A
    // project two hosts know stands under each, with that host's conversations only, and its other tabs at its first.
    const hostCards = state.hosts.filter((card) => card.enabled);
    const hostOfEntry = (entry: SidebarEntry): AgentHostId | null => {
      if (entry.kind !== 'item' || entry.item.kind !== 'agent') return null;
      const of = hostOfConversation(entry.item.threadId)?.hostId ?? null;
      return of !== null && hostCards.some((card) => card.hostId === of) ? of : null;
    };
    const hostsOfGroup = (group: TabGroup, entries: SidebarEntry[]): AgentHostCard[] => hostCards.filter((card) => card.roots.includes(group.root!) || entries.some((entry) => hostOfEntry(entry) === card.hostId));
    /**
     * The sections a project stands in: the hosts that know it (a host that archived it among them), less the ones it
     * is archived in; none of them, Mozel's own section (null) unless archived there. Empty: it stands nowhere.
     */
    const sectionsOf = (group: TabGroup, entries: SidebarEntry[]): ProjectSection[] => {
      const known = [...new Set([...hostsOfGroup(group, entries).map((card) => card.hostId), ...this.knownBy(group.root!, state)])].filter((one) => hostCards.some((card) => card.hostId === one));
      return shownSections(group.root!, HOST_IDS.filter((one) => known.includes(one)), marks);
    };
    /** What a project shows in each section it stands in: that host's conversations, the folder's other tabs in the first. */
    const perSection = (group: TabGroup, entries: SidebarEntry[]): Array<{ section: ProjectSection; own: SidebarEntry[]; first: boolean }> =>
      sectionsOf(group, entries).map((section, index) => ({
        section,
        first: index === 0,
        own: section === null ? entries : entries.filter((entry) => {
          const of = hostOfEntry(entry);
          return of === section || (index === 0 && of === null);
        }),
      }));
    const hostRows = new Map<AgentHostId, HTMLElement[]>(hostCards.map((card) => [card.hostId, []]));
    // The conversations this sidebar lists as rows of their own, told to main for the Agent picker: a lead, never a
    // sub-agent nested under it or hidden; a pinned one counts.
    const rows = new Set<string>(onBoard.threads);
    const withRows = new Set<string>(onBoard.threads);
    // Only what the right sidebar shows: a project archived in one section lends that section's rows to nothing.
    for (const { lead, homes } of projects.values())
      for (const { own, section } of onBoard.roots.has(lead.root!) ? [] : perSection(lead, entriesOf(homes)))
      for (const entry of section === null ? [] : own) {
        const items = entry.kind === 'item' ? [entry.item] : entry.split.itemIds.map((id) => snap?.items[id]).filter((one): one is Item => one !== undefined);
        for (const item of items) {
          if (item.kind !== 'agent') continue;
          const task = taskOfItem(state.tasks, item);
          const status = state.threads.find((thread) => thread.id === item.threadId)?.status;
          if (!task || (parentOf(task) === null && subagentHasRow(task, status))) rows.add(item.threadId);
          if (!task || subagentHasRow(task, status)) withRows.add(item.threadId);
        }
      }
    this.listed = rows;
    const shownSig = [...withRows].sort().join('\n');
    const shownChanged = shownSig !== this.shownSig;
    this.shownSig = shownSig;
    this.shown = withRows;
    if (shownChanged) this.inbox?.listedChanged();
    const rowsSig = [...rows].sort().join('\n');
    if (rowsSig !== this.rowsTold) {
      this.rowsTold = rowsSig;
      void api.invoke('picker:rows', { threadIds: [...rows].slice(0, 2000) }).catch(() => undefined);
    }
    // How many conversations of each host's projects wait for the user (a question, an approval): said on a folded
    // kind and a folded host. One asleep does not call.
    const hostWaits = new Map<AgentHostId, number>();
    const waitingIn = (entries: SidebarEntry[]): number => {
      let n = 0;
      for (const entry of entries)
        for (const item of entry.kind === 'item' ? [entry.item] : entry.split.itemIds.map((id) => snap?.items[id])) {
          if (item?.kind !== 'agent') continue;
          const task = taskOfItem(state.tasks, item);
          if (task && this.asleep(task, state) === null && taskStateIn(state, task).bead === 'waits') n += 1;
        }
      return n;
    };
    for (const { lead, homes } of projects.values()) {
      if (onBoard.roots.has(lead.root!)) continue;
      const entries = entriesOf(homes);
      const shown = sift(lead, entries);
      if (shown === null) continue;
      // A project two hosts know stands under each, as that host's project: archived in one, it stays in the other.
      for (const { section, own, first } of perSection(lead, shown)) {
        // A folder no linked host knows is not the right sidebar's: it is reached on the left, with its tabs and tray.
        if (section === null) continue;
        // A second home of a folder with nothing of this host's in it is not drawn: the folder stands at its first.
        if (!first && own.length === 0) continue;
        // Its conversations in the order the user gave them here, the rest after them.
        const mine = this.byHand(own, agentsKey(section, lead.root!), state);
        const block = this.tabGroup(lead, mine, activeId, inLayout, state, section);
        block.dataset['host'] = section;
        if (!first) block.dataset['hostView'] = section;
        if (!searching) this.markOrder(block, section, lead.root!, mine);
        hostRows.get(section)!.push(block);
        hostWaits.set(section, (hostWaits.get(section) ?? 0) + waitingIn(own));
      }
    }
    // Each host's projects in the order the user gave them, the others after them as they came.
    for (const [hostId, blocks] of hostRows) {
      const sorted = ordered(blocks, state.rightOrder[projectsKey(hostId)], (block) => block.dataset['orderId'] ?? '');
      hostRows.set(hostId, sorted);
      if (!searching) this.orderLists.set(projectsKey(hostId), sorted.flatMap((block) => (block.dataset['orderId'] ? [block.dataset['orderId']] : [])));
    }
    // A conversation whose folder went stands under its own host, at the end of its Agents; one of no linked host
    // is not the right sidebar's.
    for (const item of loose) {
      const of = item.kind === 'agent' ? (hostOfConversation(item.threadId)?.hostId ?? null) : null;
      if (of === null || !hostRows.has(of) || (searching && !itemHit(item))) continue;
      hostRows.get(of)!.push(this.itemRow(item, item.id === activeId, inLayout.has(item.id), state));
    }
    // Under each host's head, its kinds: Orca's Bot teams, Bots and Agents while its bots are on, T3 Code's Agents;
    // each under a rule of its own that folds it and makes a new one with its +. Searching, a bot shows when its name,
    // its handle or its agent match, a group by its name or its bots'.
    const botsView = searching
      ? {
          ...state.orcaBots,
          bots: state.orcaBots.bots.filter((bot) => hit([bot.name, bot.folder, bot.agent])),
          groups: state.orcaBots.groups.filter((group) => hit([group.name, ...group.botIds.map((id) => state.orcaBots.bots.find((bot) => bot.id === id)?.name ?? '')])),
        }
      : state.orcaBots;
    const botChats = botChatsOf(botsView, botChatItems);
    const botLines = [...(state.orcaBots.lines ?? []), ...state.threads];
    // (Drawn in Orca's order, which their faces are worked out in, then put in the user's.)
    const shelfOf = (part: 'bots' | 'groups'): HTMLElement[] => this.arrangeShelf(botShelf({ view: botsView, chats: botChats, rowOf: (item) => this.itemRow(item, item.id === activeId, inLayout.has(item.id), state), open: (target) => this.actions.openBot(target), chat: (botId) => this.actions.openBotChat(botId), activeId, inLayout, showing: state.panel === 'bot' ? state.botPage : null, lines: botLines, part }), part, state, searching);
    // The hosts' heads and their kinds' rules, in the hosts' order, above the cube's (kept elements: moved only when out of
    // order, so that the keyboard stays on a sign or a + through the redraws); a host that is off has its rules hidden.
    const shownRules: HTMLElement[] = [];
    const shownKinds = new Set<HTMLElement>();
    const under: Array<{ rule: HTMLElement; rows: HTMLElement[] }> = [];
    let last: Element = this.pbPins;
    const place = (el: HTMLElement): void => {
      if (last.nextElementSibling !== el) last.after(el);
      last = el;
    };
    const waits = waitList(state.threads, this.shown, state.orcaBots, Date.now());
    for (const card of hostCards) {
      const rule = this.hostRule(card);
      place(rule);
      shownRules.push(rule);
      const hostFolded = this.folded(hostSection(card.hostId));
      const kinds = kindsOf(card.hostId, card.hostId === 'orca' && state.orcaBots.on).map((info) => {
        if (info.kind === 'agents') {
          const rows = hostRows.get(card.hostId) ?? [];
          return { info, rows, count: rows.length, waits: hostWaits.get(card.hostId) ?? 0 };
        }
        const bots = info.kind === 'bots';
        return { info, rows: shelfOf(bots ? 'bots' : 'groups'), count: bots ? botsView.bots.length : botsView.groups.length, waits: bots ? botsView.bots.reduce((n, bot) => n + bot.needsYou, 0) : 0 };
      });
      for (const one of kinds) {
        const kindRule = this.kindRule(card.hostId, one.info);
        place(kindRule);
        shownKinds.add(kindRule);
        // Searching, a kind with nothing that matches keeps no rule; an empty kind keeps its rule and its + only.
        kindRule.hidden = hostFolded || (searching && one.count === 0);
        this.markKind(kindRule, one.info, card.name, one.count, one.waits);
        if (!hostFolded && !this.folded(one.info.section)) under.push({ rule: kindRule, rows: one.rows });
      }
      // Searching, a host with nothing that matches keeps no head.
      rule.hidden = searching && kinds.every((one) => one.count === 0);
      // What waits on the user under this host, at the top right of its mark, folded or open: its conversations the
      // Inbox holds, and under Orca each bot's count as its row says it (its items and its chats' asks, `botNow`), its
      // chats not counted twice.
      // (The Inbox's own list, `waitList`: only conversations the right sidebar lists, so one of a quick chat, a page's or
      // a board's chat, a project archived or not opened here waits nowhere; the hosts' counts together are the Inbox's.)
      const waiting =
        waits.conversations.filter(({ thread }) => hostOfConversation(thread.id)?.hostId === card.hostId).length +
        (card.hostId === 'orca' ? waits.bots.reduce((n, one) => n + one.now.waits, 0) : 0);
      // Orca's head says which of its bots are at work at the right end of its line; what asks is the badge's.
      const botsSay = card.hostId === 'orca' ? this.botSummary(rule, state) : '';
      this.markRule(rule, hostSection(card.hostId), `${card.name}’s projects`, [Sidebar.hostNote(card), waiting > 0 ? `${waiting} waiting` : '', botsSay].filter(Boolean).join(' · '));
      this.markBadge(rule, waiting);
      // Its tooltip says what the number counts.
      const says = waiting > 0 ? `${card.name} · ${waiting} waiting` : card.name;
      if (rule.title !== says) rule.title = says;
    }
    // The rows go in once every rule stands in its place (a row put after a rule first would push the next rule after it).
    for (const { rule, rows } of under) rule.after(...rows);
    for (const kindRule of this.kindRules.values()) if (!shownKinds.has(kindRule)) kindRule.hidden = true;
    for (const [hostId, rule] of this.hostRules) if (!hostCards.some((card) => card.hostId === hostId)) rule.hidden = true;
    // The cube's head is never shown on the right: only linked hosts have a head, and only what they know is listed.
    this.projRule.hidden = true;
    this.drawArchived(state, spaces, searching ? hit : null);
    // No project anywhere: said once, in words (a sign cannot stand for nothing).
    this.emptyNote.textContent = searching ? 'Nothing matches' : 'No projects yet';
    // (Every project archived is not "no projects": the Archived's rule at the bottom says where they are.)
    this.emptyNote.hidden = searching ? this.listEl.querySelector('.item, .tab-group, .parch-row') !== null : this.listEl.querySelector('.item, .tab-group') !== null || board.length > 0 || archived.size > 0;
    const firstRule = [...shownRules, this.projRule].find((one) => !one.hidden) ?? null;
    for (const one of this.listEl.querySelectorAll('.side-rule.lead')) one.classList.remove('lead');
    firstRule?.classList.add('lead');
    // The rows glide when the pointer changed the list; what a key changed is in place at once.
    // (A move chosen in a menu a key opened stands at once too: the command comes round through main.)
    if (!keyboardDriven() && performance.now() > this.orderStillUntil) flipTo(this.listEl, RIGHT_FLIP, listKey, previous);
    this.keepPreview();
    // The mark of what is in front, when it is a project's: its row, or the cell of its pane in a split's row.
    const at = CSS.escape(activeId ?? '');
    // (A bot's row stands for its Home Chat's tab: `data-tab`.)
    const activeRow = this.listEl.querySelector<HTMLElement>(`.item[data-id="${at}"], .pane-cell[data-id="${at}"], .item.obt-bot[data-tab="${at}"]`);
    const front = activeRow ?? this.listEl.querySelector<HTMLElement>('.ptray-day.holds-front, .tab-group-head.holds-front');
    // Inside a folded section, its rule's sign says that what is in front is there.
    const frontItem = activeId ? snap?.items[activeId] : undefined;
    let holder: HTMLElement | null = null;
    // (What is in front at a tile says so on the tile.)
    const atTile = this.pbTiles.querySelector('.pb-tile.active') !== null;
    if (!front && !atTile && frontItem && activeSpace) {
      const groupId = projectOf(frontItem, activeSpace);
      const root = activeSpace.groups.find((group) => group.id === groupId)?.root ?? null;
      const project = root !== null ? projects.get(root) : undefined;
      if (project || frontItem.kind === 'agent') {
        const owners = project ? sectionsOf(project.lead, entriesOf(project.homes)).filter((one): one is AgentHostId => one !== null) : [];
        const ofHost = frontItem.kind === 'agent' ? (hostOfConversation(frontItem.threadId)?.hostId ?? null) : null;
        holder = (ofHost !== null && owners.includes(ofHost) ? this.hostRules.get(ofHost) : undefined) ?? (owners[0] ? this.hostRules.get(owners[0]) : undefined) ?? this.projRule;
      }
    }
    // Under a host that is open, a folded Agents kind holds it instead.
    if (holder?.dataset['host'] && !holder.classList.contains('folded')) holder = this.kindRules.get(`host:${holder.dataset['host'] as AgentHostId}:agents`) ?? holder;
    for (const one of [...this.hostRules.values(), ...this.kindRules.values(), this.projRule]) one.classList.toggle('holds-front', one === holder && one.classList.contains('folded'));
    placeIndicator(this.indicator, front, previous.size === 0 || keyboardDriven() || performance.now() <= this.orderStillUntil);
    this.indicatorAt = front;
    // Another item came to the front: when it is one of this list's, the cursor goes with it and its row comes into sight.
    const laidOut = this.listEl.getClientRects().length > 0;
    if (activeId !== this.lastActiveId || (laidOut && !this.wasLaidOut)) {
      if (this.kbdKey !== null && activeId !== null && activeId !== this.lastActiveId && front) this.kbdKey = activeId;
      this.followUntil = performance.now() + FOLLOW_MS;
      requestAnimationFrame(() => this.followActive());
    }
    this.followActive();
    this.lastActiveId = activeId;
    this.wasLaidOut = laidOut;
    this.applyCursor();
  }

  // ----- the right sidebar's order by hand (shared/right-order.ts) ---------------------------------

  /** A project's conversations under a host in the order the user gave them there; its other rows stay where they were. */
  private byHand(entries: SidebarEntry[], key: string, state: UiState): SidebarEntry[] {
    const kept = state.rightOrder[key];
    const isAgent = (entry: SidebarEntry): boolean => entry.kind === 'item' && entry.item.kind === 'agent';
    const agents = entries.filter(isAgent);
    if (!kept || agents.length < 2) return entries;
    const sorted = ordered(agents, kept, (entry) => (entry.kind === 'item' && entry.item.kind === 'agent' ? entry.item.threadId : ''));
    let at = 0;
    return entries.map((entry) => (isAgent(entry) ? sorted[at++]! : entry));
  }

  /**
   * Marks a project's block under a host as a member of that host's projects, and its conversations' rows (a lead's own,
   * not a helper's in its nest: it goes with its lead) as members of the project's conversations there; the lists are kept
   * whole for a drop or a Move Up / Move Down.
   */
  private markOrder(block: HTMLElement, hostId: AgentHostId, root: string, entries: SidebarEntry[]): void {
    block.dataset['orderKey'] = projectsKey(hostId);
    block.dataset['orderId'] = root;
    const head = block.querySelector<HTMLElement>(':scope > .tab-group-head');
    if (head) head.dataset['flip'] = `project:${hostId}:${root}`;
    const key = agentsKey(hostId, root);
    const ids: string[] = [];
    for (const entry of entries) {
      if (entry.kind !== 'item' || entry.item.kind !== 'agent') continue;
      const row = block.querySelector<HTMLElement>(`:scope > .item[data-id="${CSS.escape(entry.item.id)}"]`);
      if (!row) continue;
      row.dataset['orderKey'] = key;
      row.dataset['orderId'] = entry.item.threadId;
      ids.push(entry.item.threadId);
    }
    this.orderLists.set(key, ids);
  }

  /**
   * Orca's bots (or its teams) in the user's order: the shelf draws them in Orca's (their faces' hues are given out in it),
   * and each row with what stands under it (its chats' nest) is put in its place here. Each row is dragged among its kind,
   * and its menu offers Move Up and Move Down.
   */
  private arrangeShelf(shelf: HTMLElement[], part: 'bots' | 'groups', state: UiState, searching: boolean): HTMLElement[] {
    const wrap = shelf[0];
    if (!wrap) return shelf;
    const key = part === 'bots' ? BOTS_KEY : TEAMS_KEY;
    const units: Array<{ id: string; els: HTMLElement[] }> = [];
    for (const child of [...wrap.children] as HTMLElement[]) {
      const id = child.classList.contains('obt-bot') ? (part === 'bots' ? child.dataset['bot'] : child.dataset['group']) : undefined;
      if (id) units.push({ id, els: [child] });
      else units.at(-1)?.els.push(child);
    }
    const sorted = ordered(units, state.rightOrder[key], (unit) => unit.id);
    if (sorted.some((unit, index) => unit !== units[index])) wrap.replaceChildren(...sorted.flatMap((unit) => unit.els));
    if (searching) return shelf;
    this.orderLists.set(key, sorted.map((unit) => unit.id));
    for (const unit of sorted) this.orderRow(unit.els[0]!, key, unit.id);
    return shelf;
  }

  /** A bot's or a team's row made one of its kind's order: dragged among them, and Move Up / Move Down in its menu. */
  private orderRow(row: HTMLElement, key: string, id: string): void {
    row.dataset['orderKey'] = key;
    row.dataset['orderId'] = id;
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      this.hidePreview();
      this.orderDrag = { key, id };
      row.classList.add('dragging');
      event.dataTransfer?.setData('text/plain', `${key}:${id}`);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragend', () => {
      this.orderDrag = null;
      row.classList.remove('dragging');
      this.clearDropMarkers();
    });
    row.addEventListener('dragover', (event) => {
      if (this.orderDrag?.key !== key || this.orderDrag.id === id) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = row.getBoundingClientRect();
      this.clearDropMarkers();
      row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'));
    row.addEventListener('drop', (event) => {
      if (this.orderDrag?.key !== key) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = row.getBoundingClientRect();
      this.orderDropOn(row, event.clientY > rect.top + rect.height / 2);
    });
    row.addEventListener('contextmenu', (event) => {
      const menu = this.orderMenuOf(row);
      if (!('order' in menu)) return;
      event.preventDefault();
      void api.invoke('order:menu', { x: event.clientX, y: event.clientY, order: menu.order }).catch(this.actions.report);
    });
  }

  /** The place and id of a row (or a project's block) that keeps an order by hand; null for any other. */
  private orderOf(el: HTMLElement): { key: string; id: string } | null {
    const key = el.dataset['orderKey'];
    const id = el.dataset['orderId'];
    return this.side === 'right' && key && id ? { key, id } : null;
  }

  /** What is carried let go on `target`: when both are of one place, the place's whole list with it moved there (one change). */
  private orderDropOn(target: HTMLElement, after: boolean): boolean {
    const drag = this.orderDrag;
    const on = this.orderOf(target);
    if (!drag || !on || on.key !== drag.key) return false;
    this.orderDrag = null;
    if (this.dragging) this.actions.dragItem(null);
    this.clearDropMarkers();
    if (on.id !== drag.id) this.setHandOrder(on.key, moved(this.orderLists.get(on.key) ?? [], drag.id, on.id, after));
    return true;
  }

  /** Move Up and Move Down for a row's menu, where its place keeps an order by hand and it can move. */
  private orderMenuOf(el: HTMLElement): { order: { token: string; up: boolean; down: boolean; keys: boolean } } | Record<string, never> {
    const of = this.orderOf(el);
    const list = of ? this.orderLists.get(of.key) : undefined;
    if (!of || !list || list.length < 2) return {};
    const at = list.indexOf(of.id);
    if (at === -1) return {};
    this.orderSeq += 1;
    const token = `o${this.orderSeq}`;
    this.orderAsked = { token, key: of.key, id: of.id };
    return { order: { token, up: at > 0, down: at < list.length - 1, keys: this.menuByKey } };
  }

  /** Move Up or Move Down chosen in the menu asked with `token` (main sends it back): the row one place up or down. */
  orderMove(token: string, by: -1 | 1, keys: boolean): void {
    const asked = this.orderAsked;
    if (!asked || asked.token !== token) return;
    if (keys) this.orderStillUntil = performance.now() + 1000;
    this.setHandOrder(asked.key, stepped(this.orderLists.get(asked.key) ?? [], asked.id, by));
  }

  /** A place's new list: drawn at once, and kept by main (which tells every window). */
  private setHandOrder(key: string, next: string[] | null): void {
    if (!next) return;
    this.store.update((state) => ({ rightOrder: { ...state.rightOrder, [key]: next } }));
    void api.invoke('right-order:set', { key, ids: next }).catch(this.actions.report);
  }

  // ----- the right sidebar's tiles and pinned rows (shared/pinboard.ts) ------------------------------

  /** The sign of a project's page, where a tile or a row shows one page of a project. */
  private static readonly PAGE_SIGN: Record<ProjectPage, Parameters<typeof icon>[0]> = { home: 'grid', changes: 'branch', automations: 'calendar', setup: 'layers', team: 'layers', wiki: 'note', evals: 'check', board: 'board', settings: 'settings' };

  /** The tab of an entry's conversation, its project's lead folder, and whether it can be shown now. */
  private pinboardLive(entry: PinboardEntry, state: UiState, projects: ReadonlyMap<string, { lead: TabGroup }>): { item: AgentItem | undefined; group: TabGroup | undefined; live: boolean } {
    if (entry.ref.kind === 'conversation') {
      const threadId = entry.ref.threadId;
      const item = Object.values(state.snapshot?.items ?? {}).find((one): one is AgentItem => one.kind === 'agent' && one.threadId === threadId);
      // A tab of a private space that is not in front is not this list's.
      const space = item ? this.store.spaceOfItem(item.id) : undefined;
      const shown = item !== undefined && (!space?.private || space.id === state.snapshot?.activeSpaceId);
      return { item: shown ? item : undefined, group: undefined, live: shown };
    }
    const group = projects.get(entry.ref.root)?.lead;
    return { item: undefined, group, live: group !== undefined };
  }

  /** What an entry's conversations say, most urgent first: Needs you (waits, stopped), at work, or nothing. */
  private pinboardBead(entry: PinboardEntry, state: UiState): 'needs' | 'works' | null {
    const ref = entry.ref;
    const tasks = ref.kind === 'conversation' ? state.tasks.filter((task) => task.threadId === ref.threadId) : ref.kind === 'project' ? state.tasks.filter((task) => task.root === ref.root && parentOf(task) === null && task.threadId) : [];
    let best: Bead = 'quiet';
    for (const task of tasks) {
      const { bead } = taskStateIn(state, task);
      if (this.asleep(task, state) === null && BEAD_RANK[bead] < BEAD_RANK[best]) best = bead;
    }
    return best === 'waits' || best === 'failed' ? 'needs' : best === 'works' ? 'works' : null;
  }

  /** Whether what an entry names is what is in front. */
  private pinboardInFront(entry: PinboardEntry, item: AgentItem | undefined, group: TabGroup | undefined): boolean {
    const front = this.store.activeItem();
    if (!front) return false;
    if (entry.ref.kind === 'conversation') return item !== undefined && front.id === item.id;
    if (!group) return false;
    const root = entry.ref.root;
    const ofRoot = (groupId: string | null): boolean => groupId !== null && (this.store.spaceOfGroup(groupId)?.groups.find((one) => one.id === groupId)?.root ?? null) === root;
    if (entry.ref.kind === 'page') return front.kind === 'project' && !front.threadId && front.page === entry.ref.page && ofRoot(front.groupId);
    return (front.kind === 'project' && ofRoot(front.groupId)) || ofRoot(projectOf(front, this.store.activeSpace()));
  }

  /**
   * The tiles at the top of the right sidebar and the pinned rows under the pin's rule. A tile is the left's favorite's
   * shape: open (a key with a dot) or closed (an outline), in front (the front's ground and a bar), its conversations' state
   * in its corner (Needs you, at work), dimmed with the words of why while its host is off. A pinned row is the row or the
   * folder the list would draw, in a section of its own.
   */
  private drawPinboard(
    state: UiState,
    board: readonly PinboardEntry[],
    projects: ReadonlyMap<string, { lead: TabGroup; homes: Array<{ space: Space; group: TabGroup }> }>,
    entriesOf: (homes: Array<{ space: Space; group: TabGroup }>) => SidebarEntry[],
    activeId: string | null,
    inLayout: Set<string>,
    search: { sift: (group: TabGroup, entries: SidebarEntry[]) => SidebarEntry[] | null; hit: (words: readonly string[]) => boolean; itemHit: (item: Item) => boolean; searching: boolean },
  ): void {
    const previous = keyboardDriven() ? new Map<string, number>() : snapshotPositions(this.pbTiles, '.pb-cell', (el) => el.dataset['entry'] ?? null);
    const focusedTile = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.pb-cell')?.dataset['entry'] ?? null;
    clear(this.pbTiles);
    const favorites = pinboardIn(board, 'favorite');
    if (favorites.length === 0) this.pbTiles.appendChild(h('div', { class: 'pb-empty', title: 'Favorites: drop a project or a conversation here' }, icon('star', 13)));
    favorites.forEach((entry, index) => this.pbTiles.appendChild(this.pinTile(entry, index, state, projects)));
    if (!keyboardDriven()) flipTo(this.pbTiles, '.pb-cell', (el) => el.dataset['entry'] ?? null, previous);
    if (focusedTile) this.pbTiles.querySelector<HTMLElement>(`.pb-cell[data-entry="${CSS.escape(focusedTile)}"] > .pb-tile`)?.focus({ preventScroll: true });
    // The pinned rows, under their rule; folded, the rule stays and says what is in front is there.
    const pins = pinboardIn(board, 'pinned');
    clear(this.pbPins);
    let drawn = 0;
    for (const entry of pins) {
      const { item, group, live } = this.pinboardLive(entry, state, projects);
      const away = pinboardAway(entry, state.hosts, live);
      const wrap = h('div', { class: 'pb-pin', dataset: { entry: entry.id } });
      // Searching, a pinned row shows as a row of the list would (the right's search narrows the pins too, not the tiles).
      const entries = entry.ref.kind === 'project' && group ? search.sift(group, entriesOf(projects.get(entry.ref.root)!.homes)) : null;
      if (search.searching && (item ? !search.itemHit(item) : group && entry.ref.kind === 'project' ? entries === null : !search.hit([pinboardTitle(entry, (page) => PROJECT_PAGE_TITLE[page])]))) continue;
      drawn += 1;
      if (entry.ref.kind === 'conversation' && item) wrap.appendChild(this.itemRow(item, item.id === activeId, inLayout.has(item.id), state));
      else if (entry.ref.kind === 'project' && group) {
        const block = this.tabGroup(group, entries ?? [], activeId, inLayout, state);
        if (away) {
          block.classList.add('pb-off');
          block.querySelector('.tab-group-head')?.setAttribute('title', away);
        }
        wrap.appendChild(block);
      } else wrap.appendChild(this.pinRow(entry, away, live, group, state));
      this.pbPins.appendChild(wrap);
    }
    this.pbPinRule.hidden = drawn === 0;
    this.markRule(this.pbPinRule, 'pinned', 'pinned projects and conversations');
    this.pbPins.hidden = drawn === 0 || this.folded('pinned');
    const front = pins.some((entry) => {
      const { item, group } = this.pinboardLive(entry, state, projects);
      return this.pinboardInFront(entry, item, group);
    });
    this.pbPinRule.classList.toggle('holds-front', front && this.pbPinRule.classList.contains('folded'));
  }

  /** The right's search row as the search stands: on while words narrow the list or the keyboard is in its field. */
  private drawProjectSearch(): void {
    if (this.side !== 'right') return;
    const on = filterOn(this.filter) || document.activeElement === this.prSearchInput;
    this.prSearchRow.classList.toggle('on', on);
    this.prSearchBtn.classList.toggle('on', on);
    this.prSearchBtn.setAttribute('aria-pressed', String(on));
    this.prSearchBtn.title = on ? 'End the search' : 'Search projects';
    this.prSearchBtn.setAttribute('aria-label', this.prSearchBtn.title);
  }

  /** Escape, or the magnifier while searching: the words go, the list shows everything, the keyboard goes to the list. */
  private closeProjectSearch(): void {
    this.filter = NO_FILTER;
    this.prSearchInput.value = '';
    this.render(this.store.state);
    this.listEl.focus();
  }

  /** One tile: the button and, while it is closed, the × that takes it off (the left's `fav-cell`). */
  private pinTile(entry: PinboardEntry, index: number, state: UiState, projects: ReadonlyMap<string, { lead: TabGroup }>): HTMLElement {
    const { item, group, live } = this.pinboardLive(entry, state, projects);
    const away = pinboardAway(entry, state.hosts, live);
    const bead = away ? null : this.pinboardBead(entry, state);
    const front = this.pinboardInFront(entry, item, group);
    const name = pinboardTitle(entry, (page) => PROJECT_PAGE_TITLE[page]);
    const root = entry.root;
    // Its provider's mark, small at its top left, so the provider shows at a glance: the host it was kept from (the
    // rule it was carried from, else the first that knew it), else the first host that knows it now. One mark: two at
    // this size would hide the project's own.
    const hostId = entry.hostId ?? state.hosts.find((card) => card.enabled && root !== null && card.roots.includes(root))?.hostId ?? null;
    const card = hostId ? state.hosts.find((one) => one.hostId === hostId) : undefined;
    const hostName = hostId ? (card?.name ?? hostId) : '';
    const words = [name, hostName, bead === 'needs' ? 'Needs you' : bead === 'works' ? 'At work' : '', live && !away ? 'open' : '', away ?? ''].filter(Boolean);
    const glyph = h('span', { class: 'glyph proj' }, projectMarkOf(state.projectIcons, root, 18));
    const mark = card?.mark ? h('img', { class: 'pb-host', attrs: { alt: '', src: card.mark, width: '12', height: '12', draggable: 'false' }, dataset: { host: hostId ?? '' } }) : null;
    const tile: HTMLElement = h(
      'button',
      {
        class: `fav pb-tile${live && !away ? ' live' : ''}${front ? ' active' : ''}${away ? ' away' : ''}`,
        type: 'button',
        title: words.join(' · '),
        dataset: { entry: entry.id, kind: entry.ref.kind },
        attrs: { draggable: 'true', 'aria-label': words.join(', ') },
        on: {
          click: () => void api.invoke('pinboard:open', { id: entry.id }).catch(this.actions.report),
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('pinboard:context-menu', { id: entry.id }).catch(this.actions.report);
          },
          dragstart: (event) => {
            this.pbDragging = entry.id;
            tile.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `pinboard:${entry.id}`);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          },
          dragend: () => {
            this.pbDragging = null;
            tile.classList.remove('dragging');
            this.pbMark(null);
          },
        },
      },
      glyph,
      mark,
      bead === 'needs' ? h('span', { class: 'dot attention pb-state', attrs: { 'aria-hidden': 'true' } }) : bead === 'works' ? h('span', { class: 'bead works pb-state', attrs: { 'aria-hidden': 'true' } }) : null,
    );
    return h(
      'div',
      { class: 'fav-cell pb-cell', dataset: { entry: entry.id, index: String(index) } },
      tile,
      live && !away
        ? null
        : h('button', { class: 'fav-remove pb-remove', type: 'button', title: 'Remove from Favorites', attrs: { 'aria-label': `Remove ${name} from Favorites` }, on: { click: () => void api.invoke('pinboard:remove', { id: entry.id }).catch(this.actions.report) } }, icon('x', 9)),
    );
  }

  /** A pinned row the list has no row for: a page of a project, a project without a folder now, a conversation whose tab is away. */
  private pinRow(entry: PinboardEntry, away: string | null, live: boolean, group: TabGroup | undefined, state: UiState): HTMLElement {
    const name = pinboardTitle(entry, (page) => PROJECT_PAGE_TITLE[page]);
    const front = entry.ref.kind === 'page' && this.pinboardInFront(entry, undefined, group);
    const sign = entry.ref.kind === 'page' ? icon(Sidebar.PAGE_SIGN[entry.ref.page], 14) : entry.ref.kind === 'project' ? projectMarkOf(state.projectIcons, entry.root, 14) : kindTile('agent', 14);
    const row: HTMLElement = h(
      'div',
      {
        class: `item pb-row${away ? ' pb-away' : ''}${!live && !away ? ' pb-closed' : ''}${front ? ' active' : ''}`,
        title: away ? `${name} · ${away}` : name,
        dataset: { id: `pb:${entry.id}`, entry: entry.id },
        attrs: { draggable: 'true' },
        on: {
          click: () => void api.invoke('pinboard:open', { id: entry.id }).catch(this.actions.report),
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('pinboard:context-menu', { id: entry.id }).catch(this.actions.report);
          },
          dragstart: (event) => {
            this.pbDragging = entry.id;
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `pinboard:${entry.id}`);
          },
          dragend: () => {
            this.pbDragging = null;
            row.classList.remove('dragging');
            this.pbMark(null);
          },
        },
      },
      h('span', { class: 'ico' }, sign),
      h('span', { class: 'label' }, name),
      h('span', { class: 'trail' }, away ? h('span', { class: 'pb-why' }, away) : null),
    );
    return row;
  }

  /** What is carried, as the pinboard reads it: an entry of its own, or a tab or a project's folder of the list. */
  private pbCarried(): { id: string | null; add: { itemId?: string; groupId?: string } | null; hostId?: AgentHostId } {
    if (this.pbDragging) return { id: this.pbDragging, add: null };
    const items = this.store.state.snapshot?.items ?? {};
    const itemId = this.dragging;
    if (itemId && !this.draggingSplit) {
      const item = items[itemId];
      if (item?.kind === 'agent') return { id: this.pbBoard.find((entry) => entry.ref.kind === 'conversation' && entry.ref.threadId === item.threadId)?.id ?? null, add: { itemId } };
      if (item?.kind === 'project' && !item.threadId) return { id: null, add: { itemId } };
      return { id: null, add: null };
    }
    const groupId = this.draggingGroup;
    if (groupId) {
      const root = this.store.spaceOfGroup(groupId)?.groups.find((one) => one.id === groupId)?.root ?? null;
      if (root === null) return { id: null, add: null };
      // The host whose rule it was carried from: its tile's corner mark.
      const from = this.listEl.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(groupId)}"].dragging`)?.dataset['host'];
      const hostId = HOST_SECTIONS.map((section) => section.slice('host:'.length)).find((one) => one === from) as AgentHostId | undefined;
      return { id: this.pbBoard.find((entry) => entry.ref.kind === 'project' && pinboardKey(entry.ref) === pinboardKey({ kind: 'project', root }))?.id ?? null, add: { groupId }, ...(hostId ? { hostId } : {}) };
    }
    return { id: null, add: null };
  }

  /** The drop mark: before or after a tile or a pinned row, or nowhere. */
  private pbMark(at: { el: HTMLElement; after: boolean } | null): void {
    for (const el of this.el.querySelectorAll('.pb-cell.drop-before, .pb-cell.drop-after, .pb-pin.drop-before, .pb-pin.drop-after')) el.classList.remove('drop-before', 'drop-after');
    this.pbTiles.classList.remove('drop');
    this.pbPins.classList.remove('drop');
    this.pbPinRule.classList.remove('drop');
    if (at) at.el.classList.add(at.after ? 'drop-after' : 'drop-before');
  }

  /** Where a drop lands in a place: the index among its entries, and the mark to draw. */
  private pbSpot(place: PinboardPlace, event: DragEvent): { index: number; mark: { el: HTMLElement; after: boolean } | null } {
    const parts = [...(place === 'favorite' ? this.pbTiles.querySelectorAll<HTMLElement>(':scope > .pb-cell') : this.pbPins.querySelectorAll<HTMLElement>(':scope > .pb-pin'))];
    for (const [index, el] of parts.entries()) {
      const r = el.getBoundingClientRect();
      const before = place === 'favorite' ? event.clientY < r.bottom && (event.clientY < r.top || event.clientX < r.left + r.width / 2) : event.clientY < r.top + r.height / 2;
      if (before) return { index, mark: { el, after: false } };
    }
    const last = parts.at(-1);
    return { index: parts.length, mark: last ? { el: last, after: true } : null };
  }

  /** The drops of the pinboard: onto the tiles, onto the pinned rows and their rule, and out of it onto the rest of the list. */
  private installPinboardDrops(): void {
    // A tile takes a project only; a pinned row anything the pinboard keeps.
    const takes = (place: PinboardPlace, carried: ReturnType<Sidebar['pbCarried']>): boolean => {
      if (!carried.id && !carried.add) return false;
      if (place === 'pinned') return true;
      return carried.id ? this.pbBoard.find((entry) => entry.id === carried.id)?.ref.kind === 'project' : carried.add?.groupId !== undefined;
    };
    const over = (place: PinboardPlace) => (event: DragEvent): void => {
      const carried = this.pbCarried();
      if (!takes(place, carried)) return;
      event.preventDefault();
      // Taken before the rows inside see it: a pinned row is a place on the pinboard here, not a row to drop beside.
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const spot = this.pbSpot(place, event);
      this.pbMark(spot.mark);
      (place === 'favorite' ? this.pbTiles : spot.mark ? this.pbPins : this.pbPinRule).classList.add('drop');
    };
    const drop = (place: PinboardPlace) => (event: DragEvent): void => {
      const carried = this.pbCarried();
      if (!takes(place, carried)) return;
      event.preventDefault();
      event.stopPropagation();
      const { index } = this.pbSpot(place, event);
      this.pbMark(null);
      this.pbDragging = null;
      this.cancelDrag();
      this.actions.dragItem(null);
      const done = carried.id
        ? (() => {
            // Within its own place, an entry taken out ahead of the spot leaves one place fewer before it.
            const from = pinboardIn(this.pbBoard, place).findIndex((entry) => entry.id === carried.id);
            return api.invoke('pinboard:move', { id: carried.id, place, toIndex: from !== -1 && from < index ? index - 1 : index });
          })()
        : api.invoke('pinboard:add', { place, ...carried.add, toIndex: index, ...(carried.hostId ? { hostId: carried.hostId } : {}) });
      void done.catch(this.actions.report);
    };
    for (const [el, place] of [[this.pbTiles, 'favorite'], [this.pbPins, 'pinned'], [this.pbPinRule, 'pinned']] as const) {
      el.addEventListener('dragover', over(place), true);
      el.addEventListener('drop', drop(place), true);
      el.addEventListener('dragleave', (event) => {
        if (!el.contains(event.relatedTarget as Node | null)) this.pbMark(null);
      });
    }
    // Let go anywhere else in the right sidebar, what was on the pinboard goes back to its host's list: a tile or a row of
    // its own is taken off here; a pinned tab or folder lands where the list puts it, and is taken off too.
    // While something that can be pinned is carried and nothing is pinned yet, the pin's rule shows where it goes (set a
    // frame after the drag began, by a class, as the left's bookmarks' rule: nothing is drawn again under the drag).
    this.el.addEventListener('dragstart', () =>
      requestAnimationFrame(() => {
        const carried = this.pbCarried();
        this.el.classList.toggle('pb-carrying', carried.id !== null || carried.add !== null);
      }),
    );
    for (const name of ['dragend', 'drop'] as const) document.addEventListener(name, () => this.el.classList.remove('pb-carrying'), true);
    const inBoard = (target: EventTarget | null): boolean => target instanceof Node && (this.pbTiles.contains(target) || this.pbPins.contains(target) || this.pbPinRule.contains(target));
    const room = this.el.querySelector<HTMLElement>('.projects') ?? this.el;
    room.addEventListener(
      'dragover',
      (event) => {
        if (inBoard(event.target)) return;
        // What is on the pinboard may be let go anywhere here (a row or a folder of the list takes it as it would).
        if (this.pbDragging || this.pbCarried().id) {
          event.preventDefault();
          this.pbMark(null);
        }
      },
      true,
    );
    room.addEventListener(
      'drop',
      (event) => {
        if (inBoard(event.target)) return;
        const carried = this.pbCarried();
        if (!carried.id) return;
        if (this.pbDragging) {
          event.preventDefault();
          event.stopPropagation();
          this.pbDragging = null;
        }
        void api.invoke('pinboard:remove', { id: carried.id }).catch(this.actions.report);
      },
      true,
    );
  }

  /**
   * The right sidebar's Archived: its rule while it holds anything, at the bottom of the projects; unfolded, what it
   * holds under it. Searching, only what matches (and the rule only then).
   */
  private drawArchived(state: UiState, spaces: readonly Space[], hit: ((words: readonly string[]) => boolean) | null): void {
    const area = state.archiveArea;
    const names = new Map<string, string>();
    for (const space of spaces) for (const group of space.groups) if (group.root !== null && !names.has(group.root)) names.set(group.root, group.name);
    const shown: ArchiveArea = hit
      ? { projects: area.projects.filter((one) => hit([one.name, one.root])), threads: area.threads.filter((one) => hit([one.title, names.get(one.root) ?? '', one.root])) }
      : area;
    const holds = shown.projects.length + shown.threads.length > 0;
    this.archRule.hidden = !holds;
    this.archGap.hidden = !holds;
    const open = this.archOpen || (hit !== null && holds);
    this.archRule.classList.toggle('folded', !open);
    this.archRule.classList.toggle('open', open);
    const sign = this.archRule.querySelector<HTMLElement>(':scope > .rule-sign')!;
    const label = `${open ? 'Fold' : 'Unfold'} Archived: projects out of the list and archived conversations, to be brought back`;
    sign.setAttribute('aria-expanded', String(open));
    sign.setAttribute('aria-label', label);
    sign.title = label;
    sign.classList.toggle('open', open);
    if (!holds || !open) return;
    const marksOfHosts = new Map(state.hosts.map((card) => [card.hostId as string, { name: card.name, mark: card.mark }]));
    const rows = archiveRows(shown, state.projectIcons, names, {
      unarchiveProject: (root, hostId, all) => void api.invoke('project:unarchive', { root, hostId: sectionOf(hostId), ...(all ? { all } : {}) }).catch(this.actions.report),
      deleteProject: (root, hostId, all) => void api.invoke('project:delete', { root, hostId: sectionOf(hostId), ...(all ? { all } : {}) }).catch(this.actions.report),
      hostOf: (hostId) => marksOfHosts.get(hostId) ?? null,
      unarchiveThread: (threadId) => void api.invoke('archive:thread-unarchive', { threadId }).catch(this.actions.report),
      deleteThread: (threadId) => void api.invoke('archive:thread-delete', { threadId }).catch(this.actions.report),
    });
    this.listEl.append(...rows);
    // Unfolded by a press, its rows come in as a list does (150–250 ms, the first few); by a key, at once.
    if (this.archEntering) {
      this.archEntering = false;
      if (!keyboardDriven()) rows.slice(0, 8).forEach((row, index) => enter(row, index * 12, 4));
    }
  }

  /** The Archived's rows come in once, after the press that unfolded it. */
  private archEntering = false;

  private toggleArchived(): void {
    this.archOpen = !this.archOpen;
    this.archEntering = this.archOpen;
    // A key's change never animates, its chevron's turn included (as `markRule` does for the other rules).
    if (keyboardDriven()) {
      this.archRule.classList.add('instant');
      requestAnimationFrame(() => requestAnimationFrame(() => this.archRule.classList.remove('instant')));
    }
    this.render(this.store.state);
  }

  /** The toast's Undo after a project was archived: it is in the list again, in the section it left. */
  private unarchiveFromToast(root: string, hostId: string | null | undefined, all: boolean | undefined): void {
    this.store.update({ toast: null, toastUndo: null });
    void api.invoke('project:unarchive', { root, hostId: sectionOf(hostId ?? null), ...(all ? { all } : {}) }).catch(this.actions.report);
  }

  /**
   * What takes projects out of the right sidebar's sections: Mozel's marks (each in its section; an older one without
   * a section in all of them) and what the hosts archived themselves, each in its host's section. A folder taken out
   * before (`away`) has no folder to hide.
   */
  private sectionMarks(state: UiState): SectionMark[] {
    return [
      ...(state.snapshot?.archivedProjects ?? []).map((one): SectionMark => (one.hostId === undefined ? { root: one.root } : { root: one.root, hostId: one.hostId })),
      ...state.archiveArea.projects.filter((one) => !one.away).map((one): SectionMark => (one.all ? { root: one.root } : { root: one.root, hostId: one.hostId })),
    ];
  }

  /** The hosts that know a folder as a project, an archived one included (a host's archive leaves it out of its card's roots). */
  private knownBy(root: string, state: UiState): AgentHostId[] {
    const cards = state.hosts.filter((card) => card.enabled);
    return HOST_IDS.filter((one) => cards.some((card) => card.hostId === one && card.roots.includes(root)) || state.archiveArea.projects.some((project) => !project.away && !project.all && project.root === root && project.hostId === one && cards.some((card) => card.hostId === one)));
  }

  /** What stays in the list from one drawing to the next: the indicator, the rules, the bookmarks and the pinned rows. */
  private keptInList(): HTMLElement[] {
    return [this.indicator, this.pbPinRule, this.pbPins, ...this.hostRules.values(), ...this.kindRules.values(), ...this.leftHostRules.values(), this.projRule, this.archGap, this.archRule, this.trayRule, this.bookmarksEl, this.pinRule, this.pinnedEl, this.restRule];
  }

  /** A section's rule: a thin line with the section's sign at its start, the sign the button that folds the section. */
  private makeRule(section: SectionName, kind: string, sign: Node, ...rest: Node[]): HTMLElement {
    return h(
      'div',
      { class: `side-rule ${kind}`, hidden: true, dataset: { section } },
      h('button', { class: 'chev rule-sign', type: 'button', dataset: { section }, on: { click: () => this.toggleSection(section) } }, h('span', { class: 'ico' }, sign), icon('chevron', 11)),
      h('span', { class: 'rule-line' }),
      ...rest,
    );
  }

  /** Orca's bots at work and asking, drawn on its rule after its sign (kept: drawn again only when it changed); its words. */
  private botSummary(rule: HTMLElement, state: UiState): string {
    let el = rule.querySelector<HTMLElement>('.obt-sum');
    if (!el) {
      el = h('span', { class: 'obt-sum', hidden: true });
      // At the right end of the head's line; the mark stays in the middle.
      (rule.querySelector(':scope > .chapter-right') ?? rule).append(el);
    }
    if (!state.orcaBots.on) {
      el.hidden = true;
      return '';
    }
    return drawBotSummary(el, state.orcaBots, [...(state.orcaBots.lines ?? []), ...state.threads]);
  }

  /** Where a host stands, in a few words for its rule's tooltip; '' while it is connected. */
  private static hostNote(card: AgentHostCard): string {
    const name = card.name;
    switch (card.kind) {
      case 'connected':
      case 'off':
        return '';
      case 'not-running':
        return `${name} is not running`;
      case 'needs-pairing':
        return `${name} is not paired yet (Settings › Agents)`;
      case 'connecting':
        return `Connecting to ${name}…`;
      case 'protocol':
        return `This ${name} speaks a newer protocol than Mozel knows`;
      case 'error':
        return `The link to ${name} stopped on an error`;
    }
  }

  /**
   * A host's head, made once and kept, opening a new paragraph of the list: room above it (none above the first),
   * the host's own mark (assets/hosts/) at 14 pt in the middle of a line across the sidebar, the sign that folds the
   * whole host. No name is written: the name is the sign's accessible name and the head's tooltip. What waits under
   * the host is a badge at the mark's top right, folded or open. Away (on, not connected), the mark is drawn faint
   * and the tooltip says why; the rows stay as they were.
   */
  private hostRule(card: AgentHostCard): HTMLElement {
    let rule = this.hostRules.get(card.hostId);
    if (!rule) {
      // The mark where the sign stands; the cube in its place until main has read the host's picture.
      const sign = h('span', { class: 'host-sign' }, h('img', { class: 'host-mark', hidden: true, attrs: { alt: '', width: '14', height: '14', draggable: 'false' } }), h('span', { class: 'host-fallback' }, projectGlyph(12)));
      const section = hostSection(card.hostId);
      rule = this.makeRule(section, 'host-rule chapter', sign);
      rule.dataset['host'] = card.hostId;
      Sidebar.chapter(rule);
      rule.querySelector(':scope > .rule-sign')!.append(h('span', { class: 'host-badge count-n', hidden: true, attrs: { 'aria-hidden': 'true' } }));
      this.hostRules.set(card.hostId, rule);
    }
    // (The count is added to the name where it is worked out, `renderProjects`.)
    if (!rule.title.startsWith(card.name)) rule.title = card.name;
    const img = rule.querySelector<HTMLImageElement>('.host-mark')!;
    const fallback = rule.querySelector<HTMLElement>('.host-fallback')!;
    if (card.mark && img.getAttribute('src') !== card.mark) img.src = card.mark;
    img.hidden = !card.mark;
    fallback.hidden = !!card.mark;
    rule.classList.toggle('away', card.kind !== 'connected');
    rule.dataset['state'] = card.kind;
    return rule;
  }

  /**
   * A kind's rule under a host's head, made once and kept: the kind's sign (the button that folds it; pointed at, the
   * chevron stands in its place), its word (a press folds too), while folded how many it holds and a dot when one
   * waits for the user, the thin line, and at the right end a + that is always there: a new bot team, bot or agent.
   */
  private kindRule(hostId: AgentHostId, info: KindInfo): HTMLElement {
    let rule = this.kindRules.get(info.section);
    if (!rule) {
      rule = this.makeRule(info.section, 'kind-rule', kindSign(info.kind));
      rule.dataset['host'] = hostId;
      rule.dataset['kind'] = info.kind;
      rule.querySelector('.rule-line')!.before(
        h('span', { class: 'kind-word', on: { click: () => this.toggleSection(info.section) } }, info.word),
        h('span', { class: 'kind-count count-n', hidden: true, attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'bead waits kind-wait', hidden: true, attrs: { role: 'img' } }),
      );
      rule.append(h('button', { class: 'kind-plus', type: 'button', title: info.plus, ...(info.kind === 'agents' ? { attrs: { 'aria-haspopup': 'menu' } } : {}), on: { click: (event) => this.kindPlus(hostId, info.kind, event.currentTarget as HTMLElement, event.detail === 0) } }, icon('plus', 12)));
      this.kindRules.set(info.section, rule);
    }
    return rule;
  }

  /** A kind's rule as its kind is now: folded or open, and folded, how many it holds and whether one waits. */
  private markKind(rule: HTMLElement, info: KindInfo, hostName: string, count: number, waits: number): void {
    this.markRule(rule, info.section, `${hostName}’s ${info.says}`);
    const folded = this.folded(info.section);
    const counted = rule.querySelector<HTMLElement>('.kind-count')!;
    counted.hidden = !folded || count === 0;
    if (counted.textContent !== String(count)) counted.textContent = String(count);
    const dot = rule.querySelector<HTMLElement>('.kind-wait')!;
    dot.hidden = !folded || waits === 0;
    const says = `${waits} ${waits === 1 ? 'waits' : 'wait'} for you`;
    if (dot.title !== says) {
      dot.title = says;
      dot.setAttribute('aria-label', says);
    }
  }

  /**
   * A host's head as the line that divides the sidebar by provider: a line on each side of its sign, the sign in the
   * middle. The right part also holds what Orca's bots do (its summary).
   */
  private static chapter(rule: HTMLElement): void {
    rule.classList.add('chapter');
    const sign = rule.querySelector(':scope > .rule-sign')!;
    sign.before(h('span', { class: 'rule-line chapter-left' }));
    const line = rule.querySelector(':scope > .rule-line:not(.chapter-left)')!;
    const right = h('span', { class: 'chapter-right' });
    line.replaceWith(right);
    right.append(line);
  }

  /** A host's count at the top right of its mark: how many wait for the user, the number alone (`lib/count.ts`). */
  private markBadge(rule: HTMLElement, waiting: number): void {
    const badge = rule.querySelector<HTMLElement>('.host-badge');
    if (badge) showCount(badge, waiting);
  }

  /**
   * A kind's +: Bot teams the New Bot Team sheet, Bots the New Bot sheet; Agents a menu: New Agent (the new-task desk
   * for that host) or New Project… (its card, under this rule).
   */
  private kindPlus(hostId: AgentHostId, kind: HostKind, button: HTMLElement, byKey: boolean): void {
    if (kind !== 'agents') return this.actions.openBot({ kind: kind === 'bots' ? 'new-bot' : 'new-group' });
    const box = button.getBoundingClientRect();
    void api.invoke('host:plus-menu', { x: Math.round(box.left), y: Math.round(box.bottom + 4) }).then((chosen) => {
      if (chosen === 'agent') this.actions.newTask(undefined, hostId);
      else if (chosen === 'project') this.showNewProject(hostId, byKey ? button : null);
    }, this.actions.report);
  }

  /**
   * New Project's card (components/new-project.ts), under the host's Agents rule (else at the list's top): the right
   * sidebar stays out while it is open. `made`: told once a host took it (the desk chooses it then).
   */
  showNewProject(hostId: AgentHostId | null, back: HTMLElement | null = null, made?: (made: { root: string; added: AgentHostId[] }) => void): void {
    if (this.side !== 'right') return;
    const from = back ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    this.actions.hold('new-project');
    const anchorOf = (): HTMLElement | null => {
      const host = hostId ?? this.store.state.hosts.find((card) => card.enabled)?.hostId ?? null;
      return host ? (this.kindRules.get(`host:${host}:agents`) ?? this.hostRules.get(host) ?? null) : null;
    };
    anchorOf()?.scrollIntoView({ block: 'nearest' });
    openNewProject({
      host: this.el,
      anchor: anchorOf,
      hosts: () => this.store.state.hosts,
      hostId,
      homeDir: this.store.state.info?.homeDir ?? null,
      back: () => (from?.isConnected ? from : null),
      ...(made ? { made } : {}),
      closed: () => this.actions.release('new-project'),
    });
  }

  private wasLaidOut = false;
  /** The left list's place, written down as it is scrolled (lib/scroll-keep.ts); null on the right. */
  private listKeeper: ScrollKeeper | null = null;
  /** Where each space's list was left, by space. */
  private readonly spacePlaces = new Map<string, { place: KeptPlace | null; front: string | null }>();
  /** Until when the list keeps the row of the tab in front in sight (0: it is the user's to scroll). */
  private followUntil = 0;

  /**
   * The sidebar has just been laid out again (shown by a key's or a press's change of shape): the mark of the tab in
   * front goes onto its row in this very frame, before anything reads or paints it. While the list was hidden the mark
   * could not be measured and waited unplaced; a glide shows the list some frames after the store changed, and the
   * first of them would still have the mark where it had been.
   */
  placeMark(): void {
    if (this.indicatorAt?.isConnected) placeIndicator(this.indicator, this.indicatorAt, true);
  }

  private followActive(): void {
    if (performance.now() > this.followUntil || this.listEl.getClientRects().length === 0) return;
    const row = this.listEl.querySelector<HTMLElement>('.item.active, .pane-cell.active, .bmk.active');
    if (row) this.bringIntoSight(row);
  }

  /**
   * Scrolls the open list, and only it, so that `row` is in sight. (Not `scrollIntoView`: that
   * also moves every clipped box above the list, the stage the spaces slide in among them.)
   * Where the row is comes from the layout, not from where it is painted: a row that is still
   * gliding to its place (a tab opened above it a moment ago) is measured where it will end up.
   */
  private bringIntoSight(row: HTMLElement): void {
    const list = this.listEl;
    let top = 0;
    for (let el: HTMLElement | null = row; el && el !== list; el = el.offsetParent instanceof HTMLElement ? el.offsetParent : null) top += el.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 4);
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
  }

  /** The mark of a task: a full dot waits for you, a ring works, a square has changes to read, a small dot is quiet. */
  private bead(task: UiState['tasks'][number], state: UiState): HTMLElement {
    const { status, bead } = taskStateIn(state, task);
    const says = `${BEAD_SAYS[bead]}${status.text && status.text !== 'quiet' && status.text !== 'idle' ? ` · ${status.text}` : ''}`;
    // Put to sleep: its mark does not call. It says until when, and what it would say awake.
    const until = this.asleep(task, state);
    if (until !== null) {
      const sleeps = `Asleep until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${says}`;
      return h('span', { class: 'bead asleep', title: sleeps, dataset: { bead: 'quiet' }, attrs: { role: 'img', 'aria-label': sleeps } });
    }
    // At its provider's usage limit: held until the limit resets. The turn that hit the limit ended as failed, which
    // would call for the user; what calls is a question of the agent's, and that is still said first.
    const line = task.threadId ? state.threads.find((thread) => thread.id === task.threadId) : undefined;
    const limited = line?.limited ?? null;
    if (limited !== null && limited > Date.now() && line?.waiting === 0) {
      const held = `At the usage limit until ${new Date(limited).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${says}`;
      return h('span', { class: 'bead limited', title: held, dataset: { bead: 'quiet' }, attrs: { role: 'img', 'aria-label': held } });
    }
    return h('span', { class: `bead ${bead}`, title: says, dataset: { bead }, attrs: { role: 'img', 'aria-label': says } });
  }

  /** The time a task's conversation sleeps until, when it sleeps. */
  private asleep(task: UiState['tasks'][number], state: UiState): number | null {
    const until = task.threadId ? (state.threads.find((thread) => thread.id === task.threadId)?.snooze ?? null) : null;
    return until !== null && until > Date.now() ? until : null;
  }

  /**
   * A task's ball (lib/pixel-ball.ts): a lead, or a child paler and smaller, in its team's hue while it works, saying
   * what its mark says (asleep and held are at rest). On its own row, what it asked for that runs stands beside it as
   * cells (`orbit`); on its own row in the right sidebar it moves, and its row carries the sweep (`itemRow`).
   */
  private figure(task: UiState['tasks'][number], state: UiState, size?: number, orbit = false): HTMLElement {
    const mark = this.bead(task, state);
    const bead = (mark.dataset['bead'] ?? 'quiet') as Bead;
    const own = mark.classList.contains('asleep') ? 'asleep' : mark.classList.contains('limited') ? 'limited' : bead;
    const { level } = figureOf(task, state.tasks);
    const marks = orbit ? orbitIn(state, task) : [];
    const below = orbitWords(marks);
    return agentBall({
      level,
      tone: figureToneOf(state, task),
      state: own === bead ? ballState(bead) : 'still',
      size: size ?? (level === 'lead' ? 16 : 12),
      key: task.id,
      moves: orbit && this.side === 'right',
      says: below ? `${mark.title} · ${below}` : mark.title,
      mark: own,
      below: marks,
    });
  }

  /**
   * A folded folder's Leads, as small figures in one urgency order (what waits for the user first): three at most, then
   * how many more. The figures of their children are in their nests; an open folder's rows show every figure itself.
   */
  private leadsOf(entries: SidebarEntry[], state: UiState): HTMLElement | null {
    const items = entries.flatMap((entry) => (entry.kind === 'item' ? [entry.item] : entry.split.itemIds.map((id) => state.snapshot?.items[id]).filter((item): item is Item => item !== undefined)));
    const leads = items
      .map((item) => taskOfItem(state.tasks, item))
      .filter((task): task is UiState['tasks'][number] => task !== undefined && parentOf(task) === null)
      .map((task) => this.figure(task, state, 13))
      .sort((a, b) => BEAD_RANK[(a.dataset['bead'] ?? 'quiet') as Bead] - BEAD_RANK[(b.dataset['bead'] ?? 'quiet') as Bead]);
    if (leads.length === 0) return null;
    const more = leads.length - 3;
    return h('span', { class: 'head-figs' }, ...leads.slice(0, 3), more > 0 ? h('span', { class: 'head-more', title: `${more} more` }, `+${more}`) : null);
  }

  /** The tile of a tab's kind; a task's tab wears its agent's figure instead (`figure`). */
  private itemIcon(item: Item): Node {
    return itemIcon(item);
  }

  private itemTitle(item: Item): string {
    return itemTitle(item);
  }

  /**
   * `splitBlock`: a split as one row of the list, divided into a cell per pane. Its sign stands where a tab's icon
   * stands: the split's own panes, drawn; pressed, it offers the patterns the panes can be arranged in, and the row is
   * dragged by it (to move the split, into a folder, onto Favorites or Bookmarks). Each cell is a pane: its page's icon
   * and title. A press on a cell brings the split to the front with that pane in front, which is lit; a cell dragged
   * out of the row takes its page out of the split; a tab dropped on a cell joins the split beside it (or trades
   * places, from the same split). Narrow cells show their icons only (a container query on each cell). Under the
   * pointer, a × closes the split (asked first).
   */
  /**
   * A split as the right sidebar shows it (projects and their agents): each conversation in it as its own ordinary
   * row, with a small sign of the split at its end; the pages stay in the left sidebar's list. A split with no
   * conversation, and any split on the left, is the row of cells.
   */
  private splitRows(split: Split, activeId: string | null, state: UiState): HTMLElement[] {
    if (this.side !== 'right') return [this.splitBlock(split, activeId, state)];
    const items = split.itemIds.map((id) => state.snapshot?.items[id]).filter((item): item is Item => item !== undefined);
    const agents = items.filter((item) => item.kind === 'agent');
    if (agents.length === 0) return [this.splitBlock(split, activeId, state)];
    const others = items.filter((item) => item.kind !== 'agent').map((item) => this.itemTitle(item));
    return agents.map((item) => {
      const row = this.itemRow(item, item.id === activeId, true, state);
      const says = others.length > 0 ? `In a split with ${others.join(', ')}` : 'In a split';
      row.querySelector('.trail')?.prepend(h('span', { class: 'row-split', title: says, attrs: { role: 'img', 'aria-label': says } }, splitGlyph(split.root, 12)));
      return row;
    });
  }

  private splitBlock(split: Split, activeId: string | null, state: UiState): HTMLElement {
    const snap = state.snapshot;
    const ids = split.itemIds;
    const n = ids.length;
    const shown = this.store.activeSpace()?.layout?.splitId === split.id;
    const panes = ids.map((id) => snap?.items[id]).filter((item): item is Item => item !== undefined);
    const names = panes.map((item) => this.itemTitle(item));
    const arrangeOpen = this.arrangePop?.dataset['split'] === split.id;
    const grip = h(
      'button',
      {
        class: 'panes-grip',
        type: 'button',
        title: `${split.name} · arrange its panes · drag to move the split`,
        attrs: { 'aria-label': `Arrange the panes of ${split.name}`, 'aria-haspopup': 'true', 'aria-expanded': String(arrangeOpen) },
        on: {
          click: (event) => {
            event.stopPropagation();
            if (this.arrangePop?.dataset['split'] === split.id) this.hideArrange();
            else this.showArrange(split.id);
          },
        },
      },
      splitGlyph(split.root, 16),
    );
    const cells = panes.map((item, pane) => this.paneCell(item, pane, split, shown && item.id === activeId, state));
    const naming =
      this.editingSplit === split.id
        ? this.inlineRename(`split:${split.id}`, split.name, (value) => void api.invoke('split:rename', { splitId: split.id, name: value }).catch(this.actions.report), () => (this.editingSplit = null), 'name')
        : null;
    const close = h(
      'button',
      {
        class: 'iconbtn sm panes-close',
        type: 'button',
        title: 'Close every tab in the split',
        attrs: { 'aria-label': `Close the ${n} tabs of the split` },
        on: {
          click: (event) => {
            event.stopPropagation();
            // Asked beside the split's row (redrawn while the question is up, so it is looked up by its split each time).
            const at = (): HTMLElement | null => this.el.querySelector<HTMLElement>(`.panes-row[data-split="${CSS.escape(split.id)}"]`);
            void confirmed(destroyQuestion({ icon: 'layout', title: `Close ${n} tabs in “${split.name}”?`, deed: `Close ${n} Tabs` }), at).then((yes) => {
              if (yes) void api.invoke('split:close', { splitId: split.id }).catch(this.actions.report);
            });
          },
        },
      },
      icon('x', 12),
    );
    const row: HTMLElement = h(
      'div',
      {
        // Two lines when a cell says what it runs on, as tall as the rows beside it.
        class: `panes-row${shown ? ' shown' : ''}${shown && state.focus ? ' focused' : ''}${cells.some((cell) => cell.querySelector('.item-words')) ? ' speaks' : ''}`,
        dataset: { split: split.id, panes: String(n) },
        attrs: { role: 'group', 'aria-label': `Split: ${names.join(', ')}`, draggable: 'true' },
        on: {
          // The row moves as one from its sign or from between its cells; a drag that begins on a cell is that pane's.
          dragstart: (event) => {
            const from = event.target as HTMLElement;
            if (from.closest('.pane-cell, input')) {
              if (from.closest('input')) event.preventDefault();
              return;
            }
            this.hidePreview();
            this.hideArrange();
            this.draggingSplit = split.id;
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `split:${split.id}`);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          },
          dragend: (event) => {
            if ((event.target as HTMLElement).closest('.pane-cell')) return;
            this.draggingSplit = null;
            row.classList.remove('dragging');
            this.clearDropMarkers();
          },
          // A tab carried onto the row's sign joins the split as its last pane (onto a cell: beside that pane).
          dragover: (event) => {
            if (this.dragging && !ids.includes(this.dragging) && n < MAX_PANES) {
              event.preventDefault();
              event.stopPropagation();
              this.clearDropMarkers();
              row.classList.add('drop');
              return;
            }
            // A bookmark, a bookmark folder or a favorite lands before or after the split, as beside a row.
            if (this.draggingBookmark || this.draggingFavorite || this.draggingFolder !== null) {
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.clearDropMarkers();
              row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
            }
          },
          dragleave: (event) => {
            if (!row.contains(event.relatedTarget as Node | null)) row.classList.remove('drop', 'drop-before', 'drop-after');
          },
          drop: (event) => {
            const rect = row.getBoundingClientRect();
            const after = event.clientY > rect.top + rect.height / 2;
            row.classList.remove('drop', 'drop-before', 'drop-after');
            if (this.dragging && !ids.includes(this.dragging) && n < MAX_PANES) {
              event.preventDefault();
              event.stopPropagation();
              const dragging = this.dragging;
              this.actions.dragItem(null);
              void api.invoke('split:add', { splitId: split.id, itemId: dragging }).catch(this.actions.report);
              return;
            }
            const space = this.store.activeSpace();
            const place = { groupId: space?.groupOf[split.id] ?? null, pinned: split.pinned };
            const anchor = after ? (ids[n - 1] ?? null) : (ids[0] ?? null);
            if (this.draggingFolder !== null) {
              event.preventDefault();
              event.stopPropagation();
              this.clearDropMarkers();
              void this.landFolderFromLibrary(anchor, after, event.altKey);
            } else if (this.draggingBookmark || this.draggingFavorite) {
              event.preventDefault();
              event.stopPropagation();
              this.clearDropMarkers();
              void this.landFromLibrary(anchor, after, place, event.altKey);
            }
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('split:context-menu', { splitId: split.id, x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
        },
      },
      grip,
      ...(naming ? [naming] : cells),
      split.favoriteId ? h('span', { class: 'panes-fav', title: 'In Favorites', attrs: { role: 'img', 'aria-label': 'In Favorites' } }, icon('star', 10)) : null,
      close,
    );
    // Another split or a folder carried over it lands before or after it.
    this.installBlockReorder(row, split.id, () => {
      const space = this.store.activeSpace();
      return { first: split.itemIds[0] ?? null, last: split.itemIds[split.itemIds.length - 1] ?? null, groupId: space?.groupOf[split.id] ?? null, pinned: split.pinned };
    });
    return row;
  }

  /** One pane of a split's row: a button named for what it shows (the pane in front is lit and current), a pane to drag out. */
  private paneCell(item: Item, pane: number, split: Split, lit: boolean, state: UiState): HTMLElement {
    const ids = split.itemIds;
    const title = this.itemTitle(item);
    const task = taskOfItem(state.tasks, item);
    // What its row said, the cell says: that it asks something, or that it waits for the user.
    const waits = (item.kind === 'web' && state.asking.includes(item.id)) || (item.kind === 'terminal' && sessionsOf(item).some((sessionId) => state.attention.includes(sessionId)));
    const classes = ['pane-cell'];
    if (lit) classes.push('active');
    if (item.kind === 'web' && item.loading) classes.push('loading');
    if (item.kind === 'web' && item.asleep) classes.push('asleep');
    const cell: HTMLElement = h(
      'div',
      {
        class: classes.join(' '),
        title,
        dataset: { id: item.id, pane: String(pane) },
        attrs: { role: 'button', draggable: 'true', 'aria-label': `Show ${title}`, ...(lit ? { 'aria-current': 'true' } : {}) },
        on: {
          click: (event) => {
            this.kbdKey = item.id;
            // A press of the pointer (not Enter on the cursor's cell, which arrives here as a click too).
            if (event.detail > 0) this.cursorLive = false;
            this.actions.activateItem(item.id);
          },
          auxclick: (event) => {
            if (event.button === 1) this.actions.closeItem(item.id);
          },
          contextmenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
            void api.invoke('item:context-menu', { itemId: item.id }).catch(this.actions.report);
          },
          // Carried out of the row, the page leaves the split where it is let go: beside a row, at the end, in a folder.
          dragstart: (event) => {
            this.hidePreview();
            this.hideArrange();
            this.dragging = item.id;
            cell.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', item.id);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            this.actions.dragItem(item.id);
          },
          dragend: () => {
            this.dragging = null;
            cell.classList.remove('dragging');
            this.clearDropMarkers();
            this.actions.dragItem(null);
          },
          // A tab dropped on a pane joins the split beside it; a pane of the same split trades places with it.
          dragover: (event) => {
            if (!this.dragging || this.dragging === item.id) return;
            event.preventDefault();
            event.stopPropagation();
            this.clearDropMarkers();
            cell.classList.add(ids.includes(this.dragging) ? 'drop-swap' : 'drop-into');
          },
          dragleave: () => cell.classList.remove('drop-swap', 'drop-into'),
          drop: (event) => {
            if (!this.dragging || this.dragging === item.id) return;
            event.preventDefault();
            event.stopPropagation();
            const dragging = this.dragging;
            this.clearDropMarkers();
            this.actions.dragItem(null);
            const from = ids.indexOf(dragging);
            void this.ensureShown(item.id).then(() => {
              if (from !== -1) this.actions.swapPanes(from, pane);
              else if (ids.length < MAX_PANES) this.actions.insertPane(pane, dragging, 'auto'); // the pane splits along its longer side
              else this.actions.assignPane(pane, dragging);
            });
          },
        },
      },
      h('span', { class: 'ico' }, task ? this.figure(task, state, 14) : this.itemIcon(item)),
      h('span', { class: 'label' }, title),
      waits ? h('span', { class: 'dot attention', title: 'Waits for you', attrs: { role: 'img', 'aria-label': 'Waits for you' } }) : null,
    );
    return cell;
  }

  /**
   * Only which tab is in front changed since the list was last drawn, and both rows stand in sight as plain rows: the
   * marks move (its class, the indicator, the cursor) and nothing is made anew (with hundreds of tabs, rebuilding every
   * row of both sidebars on each tab switch is slow). Any other change, or a row in a split, a folded section, a nest
   * or out of the list, draws the whole list.
   */
  private frontOnly(state: UiState): boolean {
    const snap = state.snapshot;
    const keys = (Object.keys(state) as Array<keyof UiState>).filter((key) => key !== 'snapshot' && key !== 'hoverUrl');
    const refs = keys.map((key) => state[key]);
    const json = JSON.stringify(snap, (key, value: unknown) => (key === 'activeItemId' ? undefined : value));
    const before = this.drawnFrom;
    this.drawnFrom = { refs, snap: json };
    if (!before || !snap || before.snap !== json || before.refs.length !== refs.length || refs.some((ref, i) => ref !== before.refs[i])) return false;
    const space = snap.spaces.find((one) => one.id === snap.activeSpaceId);
    const activeId = space?.activeItemId ?? null;
    if (activeId === this.lastActiveId) return false;
    const rowOf = (id: string | null): HTMLElement | null => (id ? this.listEl.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(id)}"], .item.obt-bot[data-tab="${CSS.escape(id)}"]`) : null);
    const plain = (row: HTMLElement | null): boolean => row !== null && row.closest('.panes-row') === null && row.getClientRects().length > 0;
    const now = rowOf(activeId);
    const was = rowOf(this.lastActiveId);
    // A row that is not in this list: on the right, a tab that stands in no project (a page, a terminal of no project)
    // has none, and that is in order; anything else may be folded away or in a nest that opens for it.
    const outside = (id: string | null): boolean => {
      if (id === null) return true;
      if (this.side === 'left') return false;
      const item = snap.items[id];
      const group = space?.groups.find((one) => one.id === space.groupOf[id]);
      return item !== undefined && item.kind !== 'agent' && (group === undefined || group.root === null);
    };
    if (!(plain(now) || (now === null && outside(activeId)))) return false;
    if (!(plain(was) || (was === null && outside(this.lastActiveId)))) return false;
    was?.classList.remove('active');
    now?.classList.add('active');
    placeIndicator(this.indicator, now, keyboardDriven());
    this.indicatorAt = now;
    if (this.kbdKey !== null && activeId !== null && now) this.kbdKey = activeId;
    this.followUntil = performance.now() + FOLLOW_MS;
    requestAnimationFrame(() => this.followActive());
    this.followActive();
    this.lastActiveId = activeId;
    this.applyCursor();
    return true;
  }

  /** What is carried lands at the end of the ordinary list: let go in the open room under the last row, or on its rule. */
  private landAtEnd(event: DragEvent): void {
    if (this.draggingFolder !== null) {
      event.preventDefault();
      void this.landFolderFromLibrary(null, false, event.altKey);
      return;
    }
    if (this.draggingBookmark || this.draggingFavorite) {
      event.preventDefault();
      void this.landFromLibrary(null, false, { groupId: null, pinned: false }, event.altKey);
      return;
    }
    if (!this.dragging && !this.draggingSplit && !this.draggingGroup) return;
    event.preventDefault();
    this.dropHere(null, false, { groupId: null, pinned: false });
  }

  /**
   * The one way a sidebar drag ends on the list: whatever is being dragged (a tab, a split or a
   * folder) lands next to `anchor` (null = end), joins the folder and pinned state of that place.
   * Main applies it as one change, so nothing can be half-moved.
   */
  private dropHere(anchor: string | null, after: boolean, place: { groupId: string | null; pinned: boolean }): void {
    const kind = this.draggingGroup ? 'group' : this.draggingSplit ? 'split' : this.dragging ? 'item' : null;
    const id = this.draggingGroup ?? this.draggingSplit ?? this.dragging;
    if (!kind || !id) return;
    if (kind === 'group' && (place.groupId === id || place.pinned)) return; // folders do not nest or pin
    if (this.dragging) this.actions.dragItem(null);
    // The space of the list the drop landed in: the anchor's, the folder's, else the open space's. A tab from another
    // space moves there first (the right sidebar draws every space's projects).
    const spaceId = (anchor !== null ? this.store.spaceOfItem(anchor) : place.groupId !== null ? this.store.spaceOfGroup(place.groupId) : this.store.activeSpace())?.id;
    void api.invoke('list:drop', { kind, id, anchor, after, groupId: kind === 'group' ? null : place.groupId, pinned: kind === 'group' ? false : place.pinned, ...(spaceId ? { spaceId } : {}) }).catch(this.actions.report);
  }

  /** The folder an item sits in, directly or through its split. */
  private folderOf(itemId: string): string | null {
    const space = this.store.spaceOfItem(itemId);
    if (!space) return null;
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    return (split ? space.groupOf[split.id] : space.groupOf[itemId]) ?? null;
  }

  /**
   * A block (split or folder) takes before/after drops of other splits and folders: the dragged
   * block lands beside this one. `bounds()` gives this block's first and last tab (null when it
   * is empty) and the place it occupies.
   */
  private installBlockReorder(block: HTMLElement, selfId: string, bounds: () => { first: string | null; last: string | null; groupId: string | null; pinned: boolean }): void {
    const accepts = (): boolean => (this.draggingSplit !== null && this.draggingSplit !== selfId) || (this.draggingGroup !== null && this.draggingGroup !== selfId);
    block.addEventListener('dragover', (event) => {
      if (!accepts()) return;
      // A split dropped inside a folder block (not on its rows) joins it: let the folder handle that.
      if (this.draggingSplit && block.classList.contains('tab-group') && !(event.target as HTMLElement).closest('.panes-row')) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = block.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      block.classList.toggle('drop-after', after);
      block.classList.toggle('drop-before', !after);
    });
    block.addEventListener('dragleave', (event) => {
      if (!block.contains(event.relatedTarget as Node | null)) block.classList.remove('drop-before', 'drop-after');
    });
    block.addEventListener('drop', (event) => {
      if (!accepts()) return;
      if (this.draggingSplit && block.classList.contains('tab-group') && !(event.target as HTMLElement).closest('.panes-row')) return;
      event.preventDefault();
      event.stopPropagation();
      const after = block.classList.contains('drop-after');
      block.classList.remove('drop-before', 'drop-after');
      // A project among its host's projects on the right: moved there, nothing else changes.
      if (this.orderDropOn(block, after)) return;
      const b = bounds();
      const anchor = after ? b.last : b.first;
      this.dropHere(anchor, after, { groupId: b.groupId, pinned: b.pinned });
    });
  }

  /** Pane operations act on the shown split: show this one first when it is not. */
  private ensureShown(itemId: string): Promise<void> {
    const space = this.store.spaceOfItem(itemId);
    const split = space?.splits.find((sp) => sp.itemIds.includes(itemId));
    if (!split || space?.layout?.splitId === split.id) return Promise.resolve();
    return api.invoke('split:activate', { splitId: split.id }).then(() => undefined);
  }

  /** A named, collapsible group of rows. Header: chevron, name (double-click renames), count, close-all. */
  private tabGroup(folder: TabGroup, entries: SidebarEntry[], activeId: string | null, inLayout: Set<string>, state: UiState, section: ProjectSection = null): HTMLElement {
    // In a host's section a project is that host's: its name as the host has it, its fold of its own there, and
    // what its head does (fold, archive, its menu, a new conversation) is done in that section alone.
    const hostTitle = section !== null && folder.root !== null ? state.hosts.find((card) => card.hostId === section)?.titles?.[folder.root] : undefined;
    const group: TabGroup = section !== null && folder.root !== null ? { ...folder, collapsed: foldedUnder(folder, section), ...(hostTitle && this.editingGroup !== folder.id ? { name: hostTitle } : {}) } : folder;
    const inSection = section !== null && folder.root !== null ? { hostId: section } : {};
    const memberIds = new Set<string>();
    for (const e of entries) {
      if (e.kind === 'item') memberIds.add(e.item.id);
      else {
        memberIds.add(e.split.id);
        for (const id of e.split.itemIds) memberIds.add(id);
      }
    }
    const tabCount = entries.reduce((sum, e) => sum + (e.kind === 'item' ? 1 : e.split.itemIds.length), 0);
    const members = { length: entries.length };
    // On the left a folder with a root is one no linked host knows: an ordinary folder there (its chevron, Dissolve and
    // Close; no Archive, no new conversation, no project page).
    const project = group.root !== null && this.side === 'right';
    // A project's tray: named after its project (not renamed by itself), in the projects' order (not dragged).
    const tray = group.tray !== undefined;
    const toggleGroup = (event: MouseEvent | KeyboardEvent): void => {
      // ⌥ folds or unfolds every folder and split at once, as from a folder's chevron.
      if (event.altKey) void api.invoke('sidebar:collapse-all', { collapsed: !group.collapsed }).catch(this.actions.report);
      else void api.invoke('group:toggle', { groupId: group.id, ...inSection }).catch(this.actions.report);
    };
    const name =
      this.editingGroup === group.id
        ? this.groupNameField(group)
        : h(
            'span',
            {
              class: 'name',
              title: tray ? group.name : 'Double-click to rename',
              // A project's head has no chevron: its name is the control the keyboard folds and unfolds it with, and says
              // whether its agents and pages are shown (a folder of tabs keeps its chevron for that).
              ...(project ? { attrs: { role: 'button', tabindex: '0', 'aria-expanded': String(!group.collapsed), 'aria-label': group.name } } : {}),
              on: {
                dblclick: (e) => {
                  e.stopPropagation();
                  // A tray is not renamed (its name is its project's): its first click folded or unfolded it, and the
                  // double-click gives it back as it was.
                  if (tray) return void api.invoke('group:toggle', { groupId: group.id }).catch(this.actions.report);
                  window.clearTimeout(this.groupClickTimer);
                  // A project's first click folded or unfolded it at once: a double-click renames, and gives it back as it was.
                  if (project) void api.invoke('group:toggle', { groupId: group.id, ...inSection }).catch(this.actions.report);
                  this.editingGroup = group.id;
                  this.render(this.store.state);
                },
                keydown: (e) => {
                  if (!project || (e.key !== 'Enter' && e.key !== ' ')) return;
                  // Kept here: the list's own keys would act on its cursor's row.
                  e.preventDefault();
                  e.stopPropagation();
                  toggleGroup(e);
                },
              },
            },
            group.name,
          );
    const head: HTMLElement = h(
      'div',
      {
        class: `group-head tab-group-head${project ? ' project-head' : ''}${tray ? ' ptray-head' : ''}`,
        attrs: { draggable: tray ? 'false' : 'true' },
        on: {
          dragstart: (event) => {
            if ((event.target as HTMLElement).closest('input')) return event.preventDefault();
            this.hidePreview();
            this.draggingGroup = group.id;
            this.orderDrag = this.orderOf(block);
            block.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `folder:${group.id}`);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          },
          dragend: () => {
            this.draggingGroup = null;
            block.classList.remove('dragging');
            this.clearDropMarkers();
          },
          click: (event) => {
            if ((event.target as HTMLElement).closest('button, input')) return;
            if (event.detail > 1) return; // the second click of a double-click: renaming, not toggling
            const toggle = () => void api.invoke('group:toggle', { groupId: group.id }).catch(this.actions.report);
            // A project's head folds and unfolds at the first press, wherever it is pressed (a double-click on its name
            // still renames: its second click is let go above). Rename is also in its menu.
            if (project || tray) return toggleGroup(event);
            if ((event.target as HTMLElement).closest('.name')) {
              // The name renames on double-click: wait long enough to tell the two apart.
              window.clearTimeout(this.groupClickTimer);
              this.groupClickTimer = window.setTimeout(() => {
                if (this.editingGroup !== group.id) toggle();
              }, 260);
            } else toggle();
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('group:context-menu', { groupId: group.id, x: event.clientX, y: event.clientY, ...inSection, ...(group.root !== null && !project && !tray ? { ordinary: true } : {}), ...this.orderMenuOf(block) }).catch(this.actions.report);
          },
        },
      },
      // Where a tab's icon stands: a project's own icon, the same at rest, under the pointer and with the keyboard on
      // it; a folder of the user's own keeps the folder that turns into its chevron.
      project
        ? h('span', { class: 'ico', attrs: { 'aria-hidden': 'true' } }, projectMarkOf(state.projectIcons, group.root, 14))
        : h(
            'button',
            { class: `iconbtn sm chev lead${group.collapsed ? '' : ' open'}`, title: group.collapsed ? 'Expand folder' : 'Collapse folder', attrs: { 'aria-expanded': String(!group.collapsed) }, on: { click: (e) => { e.stopPropagation(); toggleGroup(e); } } },
            // Where a tab's icon stands: a folder (a tray: its project's picture). Pointed at, it is the chevron that folds it.
            // A folder of the user's own wears the colour chosen for it; a tray, its project's mark in the project's.
            h('span', { class: 'ico' }, tray ? projectMarkOf(state.projectIcons, group.tray!, 14) : tinted(folderGlyph(14), group.colour)),
            icon('chevron', 12),
          ),
      name,
      group.favoriteId ? h('span', { class: 'fav-mark', title: 'In Favorites', attrs: { role: 'img', 'aria-label': 'In Favorites' } }, icon('star', 10)) : null,
      // The folder wears the marks of its tasks, one each, in their order: folded, it still says who waits and who works.
      group.collapsed ? this.leadsOf(entries, state) : null,
      h('span', { class: 'spacer' }),
      h(
        'span',
        { class: 'actions' },
        // A project's folder starts the next task for that project.
        // In a host's section, in that host's project: the desk opens on it, with that host's agents.
        project && group.root ? h('button', { class: 'iconbtn sm new-task', title: `New conversation in ${group.name}`, on: { click: () => this.actions.newTask(group.root!, section ?? undefined) } }, icon('plus', 12)) : null,
        // The project's own page: its setup (skills, MCP servers, Auto, scripts) and its conversations to review.
        project
          ? h(
              'button',
              {
                class: 'iconbtn sm proj-settings',
                type: 'button',
                title: `Settings of ${group.name}: who runs its agents, its skills and MCP servers, its scripts and variables`,
                on: {
                  click: (event) => {
                    event.stopPropagation();
                    void api.invoke('project:page', { groupId: group.id, page: 'settings' }).catch(this.actions.report);
                  },
                  dblclick: (event) => event.stopPropagation(),
                },
              },
              icon('settings', 12),
            )
          : null,
        // A project's one way out of the list: Archive (nothing is closed or deleted); it comes back from Archived at the
        // bottom.
        project
          ? h(
              'button',
              {
                class: 'iconbtn sm proj-archive',
                type: 'button',
                title: `Archive ${group.name}: it leaves the list, and nothing is closed or deleted (its conversations and files are kept). Archived, at the bottom, brings it back`,
                attrs: { 'aria-label': `Archive ${group.name}` },
                on: { click: (event) => { event.stopPropagation(); void api.invoke('project:archive', { groupId: group.id, hostId: section }).catch(this.actions.report); }, dblclick: (event) => event.stopPropagation() },
              },
              icon('archive', 12),
            )
          : null,
        // What the project's tray keeps: its last days or its newest pages, in a card under the head.
        tray
          ? h(
              'button',
              {
                class: `iconbtn sm tray-keep${this.trayKeepOpen === group.id ? ' on' : ''}`,
                type: 'button',
                title: `What ${group.name}’s tray keeps: the pages of its last days, or its newest pages`,
                attrs: { 'aria-label': `What ${group.name}’s tray keeps`, 'aria-haspopup': 'dialog', 'aria-expanded': String(this.trayKeepOpen === group.id) },
                on: {
                  click: (event) => {
                    event.stopPropagation();
                    if (this.trayKeepOpen === group.id) this.hideTrayKeep(true);
                    else this.showTrayKeep(group.id, group.tray!, group.name);
                  },
                  dblclick: (event) => event.stopPropagation(),
                },
              },
              icon('settings', 12),
            )
          : null,
        project ? null : h('button', { class: 'iconbtn sm', title: 'Dissolve folder (keep the tabs)', on: { click: () => void api.invoke('group:ungroup', { groupId: group.id }).catch(this.actions.report) } }, icon('single', 12)),
        project ? null : h(
          'button',
          {
            class: 'iconbtn sm',
            // As a split's: the tabs close and the folder goes with them (an empty one goes at once).
            title: tabCount === 0 ? 'Remove the folder' : 'Close the folder and its tabs',
            on: {
              click: () => {
                const close = (): void => void api.invoke('group:close', { groupId: group.id }).catch(this.actions.report);
                if (tabCount < 2) return close();
                const row = (): HTMLElement | null => this.el.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(group.id)}"] .tab-group-head`);
                void confirmed(destroyQuestion({ icon: 'folder', title: `Close ${tabCount} tabs in “${group.name}”?`, deed: `Close ${tabCount} Tabs` }), row).then((yes) => {
                  if (yes) close();
                });
              },
            },
          },
          icon('x', 12),
        ),
      ),
    );
    /** The item or split being dragged, unless it is already a member of this folder. */
    const incoming = (): string | null => {
      const id = this.draggingSplit ?? this.dragging;
      return id && !memberIds.has(id) ? id : null;
    };
    const collapsed = group.collapsed && !filterOn(this.filter);
    const block: HTMLElement = h('div', { class: `group tab-group${collapsed ? ' collapsed' : ''}${members.length === 0 ? ' empty' : ''}`, dataset: { group: group.id } }, head);
    // The project's own screen (its overview, changes, automations) has no row: its folder's head stands for it.
    const front = activeId !== null ? state.snapshot?.items[activeId] : undefined;
    if (group.root !== null && front?.kind === 'project' && front.groupId === group.id && !front.threadId) head.classList.add('holds-front');
    // Folded, it stands for the page in front when that page is in it: the highlight of the front row comes to its head.
    if (collapsed && activeId !== null && memberIds.has(activeId)) head.classList.add('holds-front');
    if (members.length === 0 && !collapsed && !tray) block.appendChild(h('div', { class: 'group-empty', title: 'Drop tabs or splits here' }));
    // Another folder dragged over this one lands before or after it (not over a tray: the trays keep the projects' order).
    if (!tray) this.installBlockReorder(block, group.id, () => {
      const home = this.store.spaceOfGroup(group.id);
      const ids = home?.itemIds ?? [];
      const own = ids.filter((id) => memberIds.has(id) || memberIds.has(home?.splits.find((sp) => sp.itemIds.includes(id))?.id ?? ''));
      return { first: own[0] ?? null, last: own[own.length - 1] ?? null, groupId: null, pinned: false };
    });
    block.addEventListener('dragover', (event) => {
      if (!incoming()) return;
      if ((event.target as HTMLElement).closest('.item, .panes-row')) return; // rows and splits handle their own drops
      event.preventDefault();
      head.classList.add('drop');
    });
    block.addEventListener('dragleave', (event) => {
      if (!block.contains(event.relatedTarget as Node | null)) head.classList.remove('drop');
    });
    block.addEventListener('drop', (event) => {
      const id = incoming();
      if (!id) return;
      if ((event.target as HTMLElement).closest('.item, .panes-row')) return;
      event.preventDefault();
      event.stopPropagation();
      head.classList.remove('drop');
      if (this.dragging) this.actions.dragItem(null);
      void api.invoke('group:add', { itemId: id, groupId: group.id }).catch(this.actions.report);
    });
    if (!collapsed && tray) this.trayDayRows(block, group, entries, activeId, inLayout, state);
    else if (!collapsed) {
      const nest = group.root !== null ? this.nestOf(entries, state.tasks) : null;
      for (const e of entries) {
        if (e.kind === 'split') {
          for (const one of this.splitRows(e.split, activeId, state)) block.appendChild(one);
          continue;
        }
        if (nest && e.item.kind === 'project' && !e.item.threadId) continue;
        if (nest?.childIds.has(e.item.id)) continue;
        const row = this.itemRow(e.item, e.item.id === activeId, inLayout.has(e.item.id), state);
        block.appendChild(row);
        if (nest && e.item.kind === 'agent') this.agentNest(block, row, e.item, nest.children.get(e.item.threadId) ?? [], group.id, activeId, inLayout, state);
      }
      // Tasks kept for later in this project: after its tabs, a ring that is not yet anything.
      if (group.root !== null) for (const draft of state.drafts.filter((one) => one.folder === group.root)) block.appendChild(this.draftRow(draft, state));
    }
    return block;
  }

  /**
   * A tray's rows under a folder per day, right under the project: Today, Yesterday, then the dates, the newest first,
   * each by the day its tabs and splits landed in the tray, whatever their kind (a page, a board, a terminal, a split;
   * each row wears its own kind's sign). A day with nothing has no folder. Today and Yesterday stand open, older days
   * folded, until the user folds or opens one (kept in the tray). A day's head stands one step in, its rows half a step
   * further.
   */
  private trayDayRows(block: HTMLElement, group: TabGroup, entries: SidebarEntry[], activeId: string | null, inLayout: Set<string>, state: UiState): void {
    const now = Date.now();
    const dated = entries.map((entry) => ({ id: entry.kind === 'split' ? entry.split.id : entry.item.id, entry }));
    for (const day of trayDays(dated, group.landed, state.snapshot?.lastActive ?? {}, now)) {
      const shut = dayFolded(day.at, now, group.dayFolds, day.key) && !filterOn(this.filter);
      const words = dayName(day.at, now);
      const foldDay = (): void => void api.invoke('tray:fold-day', { groupId: group.id, key: day.key, folded: !shut }).catch(this.actions.report);
      const dayHead = h(
        'div',
        {
          class: `group-head ptray-day${shut ? ' folded' : ''}`,
          dataset: { day: day.key, group: group.id },
          // A press anywhere on the head folds it, as a tray's; it is not dragged (the days keep their order).
          on: {
            click: (event) => {
              if (!(event.target as HTMLElement).closest('button')) foldDay();
            },
          },
        },
        h(
          'button',
          {
            class: `iconbtn sm chev lead${shut ? '' : ' open'}`,
            type: 'button',
            title: shut ? `Show ${words}` : `Hide ${words}`,
            attrs: { 'aria-expanded': String(!shut), 'aria-label': `${words} in ${group.name}` },
            on: {
              click: (event) => {
                event.stopPropagation();
                foldDay();
              },
            },
          },
          // Where a folder's icon stands, the calendar; pointed at, it is the chevron that folds it.
          h('span', { class: 'ico' }, icon('calendar', 12)),
          icon('chevron', 12),
        ),
        h('span', { class: 'name' }, words),
      );
      // Folded, it stands for the tab in front when that tab is in it (in a split of it too).
      const holds = (one: SidebarEntry): boolean => activeId !== null && (one.kind === 'split' ? one.split.itemIds.includes(activeId) : one.item.id === activeId);
      if (shut && day.items.some((one) => holds(one.entry))) dayHead.classList.add('holds-front');
      block.appendChild(dayHead);
      if (shut) continue;
      for (const { entry } of day.items) {
        const rows = entry.kind === 'split' ? this.splitRows(entry.split, activeId, state) : [this.itemRow(entry.item, entry.item.id === activeId, inLayout.has(entry.item.id), state)];
        for (const row of rows) {
          row.classList.add('in-day');
          block.appendChild(row);
        }
      }
    }
  }

  /**
   * The mark of the conversation a page or a board was last sent to: its figure, as the right sidebar draws it, and
   * its name, cut where the row is short. A press opens the conversation. None when that conversation is not known
   * here (gone, or its host not linked yet): a mark that opens nothing would mislead.
   */
  private sentMark(item: Item, state: UiState): HTMLElement | null {
    const sent = item.kind === 'web' || item.kind === 'board' ? (item.sent ?? null) : null;
    if (sent === null) return null;
    const task = state.tasks.find((one) => one.threadId === sent.threadId);
    const conversation = Object.values(state.snapshot?.items ?? {}).find((one): one is AgentItem => one.kind === 'agent' && one.threadId === sent.threadId);
    if (!task && !conversation) return null;
    const title = (conversation?.title ?? sent.title).trim() || 'a conversation';
    const says = conversation ? `Sent to “${title}”. Open it` : `Sent to “${title}”`;
    const ball = task ? this.figure(task, state, 12) : agentBall({ level: 'lead', tone: null, state: 'still', size: 12, key: sent.threadId });
    // The button says it; the figure inside is its picture.
    ball.removeAttribute('title');
    ball.removeAttribute('role');
    ball.removeAttribute('aria-label');
    ball.setAttribute('aria-hidden', 'true');
    return h(
      'button',
      {
        class: 'sent-mark',
        type: 'button',
        title: says,
        dataset: { thread: sent.threadId },
        attrs: { 'aria-label': says, draggable: 'false' },
        on: {
          click: (event) => {
            event.stopPropagation();
            if (conversation) this.actions.showProjectItem(conversation.id);
          },
          dblclick: (event) => event.stopPropagation(),
        },
      },
      ball,
      h('span', { class: 'sent-to' }, title),
    );
  }

  /**
   * In a project's folder, what belongs to one of its conversations, by that conversation's thread: its own pages
   * (Agent setup), the terminal opened beside it, the pages lent to it, its branches, and the tasks its agent started
   * (through Mozel's door: Conductor and Claude Code show those under the one that asked). A branch of a branch stands
   * in the nest of the first conversation that is no one's branch here, so that nothing goes out of sight.
   */
  private nestOf(entries: SidebarEntry[], tasks: readonly Task[]): { children: Map<string, Item[]>; childIds: Set<string> } {
    const items = entries.flatMap((e) => (e.kind === 'item' ? [e.item] : []));
    // A lead may stand in a split (beside a page): its helpers are still its own, not rows of their own.
    const inSplits = entries.flatMap((e) => (e.kind === 'split' ? e.split.itemIds.map((id) => this.store.state.snapshot?.items[id]).filter((item): item is Item => item !== undefined) : []));
    const agents = new Map([...items, ...inSplits].filter((item): item is AgentItem => item.kind === 'agent').map((item) => [item.threadId, item]));
    // The conversation that started a task (asked for it, or ran the workflow it is a phase of), by the task's own conversation.
    const askedBy = new Map(
      tasks.flatMap((task) => {
        const parent = parentOf(task);
        return task.threadId && parent ? [[task.threadId, parent] as const] : [];
      }),
    );
    const ownerOf = (item: Item): string | null => {
      const of = item.kind === 'terminal' ? (item.of ?? null) : item.kind === 'agent' ? (item.of ?? askedBy.get(item.threadId) ?? null) : item.kind === 'web' ? (item.agent?.threadId ?? null) : item.kind === 'project' ? (item.threadId ?? null) : null;
      return of !== null && agents.has(of) && !(item.kind === 'agent' && item.threadId === of) ? of : null;
    };
    const top = (threadId: string): string => {
      let at = threadId;
      for (let step = 0; step < 16; step += 1) {
        const agent = agents.get(at);
        const up = agent ? ownerOf(agent) : null;
        if (up === null) break;
        at = up;
      }
      return at;
    };
    const children = new Map<string, Item[]>();
    const childIds = new Set<string>();
    // A host's helper (a sub-agent with no transcript of its own; T3 Code keeps them inside their lead, never in a
    // list) has no row: it shows as part of its lead (the grains its figure carries, the lead's twinkle, the helper
    // line in the lead's conversation). Only while it waits for the user does it stand under its lead, until answered
    // (a row of its own would open an empty conversation).
    const hidden = new Set(tasks.filter((task) => task.threadId !== null && !subagentHasRow(task, this.store.state.threads.find((thread) => thread.id === task.threadId)?.status)).map((task) => task.threadId!));
    for (const item of items) {
      const owner = ownerOf(item);
      if (owner === null) continue;
      childIds.add(item.id);
      if (item.kind === 'agent' && hidden.has(item.threadId)) continue;
      const at = top(owner);
      children.set(at, [...(children.get(at) ?? []), item]);
    }
    return { children, childIds };
  }

  /**
   * A conversation's nest: a press on the caret at the end of its row opens it, and it opens by itself when one of its
   * tabs comes to the front. In it: a lead's team, and its tabs (the branch and its changes are the chat's to show). A
   * conversation with nothing of its own has no caret.
   */
  private agentNest(block: HTMLElement, row: HTMLElement, agent: AgentItem, children: Item[], groupId: string, activeId: string | null, inLayout: Set<string>, state: UiState): void {
    const task = state.tasks.find((one) => one.threadId === agent.threadId);
    // A lead with agents of its own: its team (who is in it, what was said, its switch), a page of its own.
    // (A host's helper that stands here while it asks is no member of a team.)
    const hasKids = children.some((child) => child.kind === 'agent' && state.tasks.find((one) => one.threadId === child.threadId)?.subagent !== true);
    const isLead = task !== undefined && parentOf(task) === null;
    const teamRow = hasKids && isLead && !children.some((child) => child.kind === 'project' && child.page === 'team');
    if (children.length === 0 && !teamRow) return;
    const holdsFront = activeId !== null && children.some((child) => child.id === activeId);
    // Opened by a press it stays open, also after a restart (kept on the conversation's tab).
    // A helper that waits for the user stands under its lead by itself: the nest opens while one asks, unless
    // the user folded it while those same ones asked.
    const asking = children.flatMap((child) => (child.kind === 'agent' && state.threads.find((one) => one.id === child.threadId)?.status === 'waiting' ? [child.threadId] : [])).join(' ');
    if (asking === '') this.askShut.delete(agent.id);
    const open = agent.nestOpen === true || (holdsFront && this.nestShut.get(agent.id) !== activeId) || (asking !== '' && this.askShut.get(agent.id) !== asking);
    const caret = h(
      'button',
      {
        class: `nest-caret${open ? ' open' : ''}`,
        type: 'button',
        title: open ? 'Fold what belongs to this conversation' : 'What belongs to this conversation: its terminals and pages, the tasks it started',
        attrs: { 'aria-expanded': String(open), 'aria-label': `${open ? 'Fold' : 'Show'} what belongs to ${agent.title}` },
        on: {
          mousedown: (event) => event.stopPropagation(),
          click: (event) => {
            event.stopPropagation();
            if (open) this.nestShut.set(agent.id, activeId);
            else this.nestShut.delete(agent.id);
            if (open && asking !== '') this.askShut.set(agent.id, asking);
            else this.askShut.delete(agent.id);
            void api.invoke('item:nest', { itemId: agent.id, open: !open }).catch(this.actions.report);
            this.render(this.store.state);
          },
        },
      },
      icon('chevron', 11),
    );
    // Folded, the agents it started stand small before its caret, each as it is now (one that waits shows its dot).
    const kids = open ? [] : children.flatMap((child) => (child.kind === 'agent' ? (state.tasks.filter((one) => one.threadId === child.threadId).slice(0, 1)) : []));
    if (kids.length > 0) row.append(h('span', { class: 'nest-minis', attrs: { 'aria-hidden': 'true' } }, ...kids.slice(0, 4).map((kid) => this.figure(kid, state, 11))));
    row.append(caret);
    if (!open) return;
    const nest = h('div', { class: 'agent-nest', dataset: { of: agent.id }, attrs: { role: 'group', 'aria-label': `What belongs to ${agent.title}` } });
    if (teamRow)
      nest.append(
        h(
          'button',
          {
            class: 'nest-row nest-team',
            type: 'button',
            title: 'Its team: who is in it, whether they talk to each other, and what was said',
            on: { click: () => void api.invoke('project:page', { groupId, page: 'team', threadId: agent.threadId }).catch(this.actions.report) },
          },
          h('span', { class: 'ico' }, icon('list', 13)),
          h('span', { class: 'label' }, 'Team'),
        ),
      );
    for (const child of children) nest.append(this.itemRow(child, child.id === activeId, inLayout.has(child.id), state));
    block.append(nest);
  }

  private groupNameField(group: TabGroup): HTMLElement {
    return this.inlineRename(
      `group:${group.id}`,
      group.name,
      (name) => void api.invoke('group:rename', { groupId: group.id, name }).catch(this.actions.report),
      () => (this.editingGroup = null),
      'name',
    );
  }

  private itemRow(item: Item, active: boolean, inLayout: boolean, state: UiState, pane?: number, groupIds?: string[]): HTMLElement {
    const session = item.kind === 'terminal' ? state.sessions.find((s) => s.id === item.sessionId) : undefined;
    // A split terminal tab waits for the user when any of its panes does.
    const attention = item.kind === 'terminal' && sessionsOf(item).some((sessionId) => state.attention.includes(sessionId));
    // Its page asks something and is not the one in view: the question waits there.
    const asks = item.kind === 'web' && state.asking.includes(item.id);
    const classes = ['item'];
    if (active) classes.push('active');
    if (inLayout) classes.push('in-layout');
    if (pane !== undefined) classes.push('in-group');
    if (item.kind === 'web' && item.loading) classes.push('loading');
    if (item.kind === 'web' && item.asleep) classes.push('asleep');
    const ofTask = taskOfItem(state.tasks, item);
    const pickedAt = ofTask ? this.picked.get(ofTask.id) : undefined;
    if (pickedAt !== undefined && performance.now() - pickedAt < 400) classes.push('picked');
    else if (ofTask && pickedAt !== undefined) this.picked.delete(ofTask.id);
    const trail = h('span', { class: 'trail' });
    if (item.kind === 'web' && item.asleep) trail.appendChild(h('span', { class: 'zz', title: 'Sleeping: reloads when shown' }, icon('moon', 11)));
    if (item.kind === 'web' && item.poppedOut) trail.appendChild(h('span', { class: 'zz', title: 'Open in its own window' }, icon('external', 11)));
    // A tab of an agent's: a profile of its own, without the user's sign-ins; lent, the agent drives it now.
    // While its agent drives it (a tool in the last seconds, or the turn that used one still at work), the sign is lit in
    // the accent and breathes (main/driving.ts): the user sees at a glance which tab is not theirs to type in now.
    if (item.kind === 'web' && item.agent) {
      const driven = item.agent.lent ? state.driving.find((one) => one.itemId === item.id) : undefined;
      if (driven) {
        classes.push('driven');
        const says = `An agent is at work in this tab: “${driven.title}”. Take it back from the page’s bar`;
        // In the agent's team hue, as its cursor and the page's rim.
        trail.appendChild(h('span', { class: 'zz drive-mark', title: says, attrs: { role: 'img', 'aria-label': says }, ...(typeof driven.tone === 'number' ? { style: { color: `var(--team-${driven.tone})` } } : {}) }, icon('bot', 11)));
      } else {
        const says = item.agent.lent ? 'Lent to an agent: it works here, in a profile without your sign-ins' : 'An agent’s tab, in a profile without your sign-ins';
        trail.appendChild(h('span', { class: 'zz', title: says, attrs: { role: 'img', 'aria-label': says } }, icon('bot', 11)));
      }
    }
    // A terminal lent to an agent: a chip that says to whom; pressed, hand it back or take it back.
    if (item.kind === 'terminal' && session?.lentTo) {
      const who = state.threads.find((thread) => thread.id === session.lentTo)?.title ?? 'a conversation';
      const says = session.lentPaused ? `You typed here: “${who}” waits until you hand it back` : `Lent to “${who}”: it reads this terminal and types after your leave`;
      trail.appendChild(
        h(
          'button',
          { class: `chip lent-term${session.lentPaused ? ' paused' : ''}`, type: 'button', title: says, attrs: { 'aria-label': says }, on: { click: (event) => { event.stopPropagation(); void api.invoke('terminal:lent-menu', { sessionId: session.id, x: event.clientX, y: event.clientY }).catch(this.actions.report); } } },
          icon('bot', 11),
        ),
      );
    }
    // A muted page keeps its sign in its row; one that plays sound has none.
    if (item.kind === 'web' && item.muted) {
      trail.appendChild(
        h(
          'button',
          { class: 'chip', title: item.muted ? 'Unmute' : 'Mute', on: { click: (event) => { event.stopPropagation(); this.actions.toggleMute(item.id, !item.muted); } } },
          icon(item.muted ? 'mute' : 'volume', 11),
        ),
      );
    }
    // A task is its agent's figure, where the tile of its kind would be: its shape, its colour and how it moves say
    // what it is and where it stands; its folder's head keeps the beads.
    const task = taskOfItem(state.tasks, item);
    const ball = task ? this.figure(task, state, undefined, true) : null;
    // The beads that speak (docs/decisions/0010-the-agent-made-visible.md): a line under its title says where it
    // stands (the question and how long it waits, why it stopped, what it answered, what it does, the size of its
    // change and its pull request, when it was done).
    const thread = item.kind === 'agent' ? state.threads.find((one) => one.id === item.threadId) : undefined;
    // At work it says nothing of its own (the tool it is in changes every second and is read by no one); the ball moves.
    const standing = task && this.editingItem !== item.id ? taskStateIn(state, task).status : null;
    const said = standing && standing.kind !== 'working' && standing.kind !== 'preparing' ? beadSays(standing, thread ?? null, { changes: state.taskChanges[task!.id], pull: task!.pull }) : null;
    // What it runs on is not on the row, neither in words nor as the provider's mark: the conversation's own model
    // chip says it.
    if (thread?.status === 'working') classes.push('working');
    // Its labels, after what it says (the user's words to sort it by).
    const labels = task?.labels ?? [];
    if ((said && said.text !== '') || labels.length > 0) classes.push('speaks');
    else if (session) trail.appendChild(sessionDot(attention ? 'attention' : session.status, attention ? 'Waiting for you' : session.status));
    if (asks) trail.appendChild(sessionDot('attention', 'Asks you something: open the tab to answer', 'Asks you something'));
    trail.appendChild(
      h(
        'button',
        {
          class: 'iconbtn sm close',
          title: 'Close',
          on: {
            click: (event) => {
              event.stopPropagation();
              this.actions.closeItem(item.id);
            },
          },
        },
        icon('x', 12),
      ),
    );
    // A board's row names the folder its file is in: the name of a file says little by itself (two folders both have
    // a plan.board), and behind another tab nothing else on screen says it. Not while the row is being renamed.
    // Not for one in Mozel's own boards folder ("notes"): that is where boards go, and says nothing.
    const folderPath = boardFolder(item);
    const ownFolder = folderPath !== null && (folderPath === state.info?.notesDir || /[\\/]Mozel(?: Dev)?[\\/]notes$/.test(folderPath));
    const folder = this.editingItem === item.id || folderPath === null || ownFolder ? null : (folderPath.split(/[\\/]/).filter(Boolean).at(-1) ?? null);
    const row: HTMLElement = h(
      'div',
      {
        class: classes.join(' '),
        // A page's row names no address on hover: its words are on the row.
        ...(item.kind === 'web' ? {} : { title: item.kind === 'board' ? shortenPath(item.path, state.info?.homeDir) : item.title }),
        dataset: { id: item.id },
        attrs: { draggable: 'true' },
        on: {
          dragstart: (event) => {
            this.hidePreview();
            this.dragging = item.id;
            this.orderDrag = this.orderOf(row);
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', item.id);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            this.actions.dragItem(item.id);
          },
          dragend: () => {
            this.dragging = null;
            row.classList.remove('dragging');
            this.clearDropMarkers();
            this.actions.dragItem(null);
          },
          dragover: (event) => {
            if (this.draggingSplit || this.draggingGroup) {
              if (pane !== undefined) return; // blocks land beside a split, never inside it (the block handles it)
              if (this.draggingGroup && this.folderOf(item.id) === this.draggingGroup) return; // a folder cannot land inside itself
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.clearDropMarkers();
              row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
              return;
            }
            if (this.draggingBookmark || this.draggingFavorite || this.draggingFolder !== null) {
              // A bookmark, a bookmark folder or a favorite dropped between tabs opens there (and leaves the library unless ⌥ is held).
              if (this.draggingFolder !== null && pane !== undefined) return; // a folder lands beside a split, never inside it
              event.preventDefault();
              const rect = row.getBoundingClientRect();
              this.clearDropMarkers();
              row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
              return;
            }
            if (!this.dragging || this.dragging === item.id) return;
            event.preventDefault();
            const rect = row.getBoundingClientRect();
            const band = (event.clientY - rect.top) / rect.height;
            const after = band > 0.5;
            this.clearDropMarkers();
            if (pane !== undefined && groupIds?.includes(this.dragging)) row.classList.add('drop-swap');
            else if (pane === undefined && band > 0.3 && band < 0.7) row.classList.add('drop-into'); // onto the tab: show both as a split
            else row.classList.add(after ? 'drop-after' : 'drop-before');
          },
          // Every mark of the row goes as the pointer leaves it: a "make a split" mark left on a tab that was only passed
          // would stand there while the drop is meant for the bookmarks above it.
          dragleave: () => row.classList.remove('drop-before', 'drop-after', 'drop-swap', 'drop-into'),
          drop: (event) => {
            if (this.draggingFolder !== null && pane === undefined) {
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.clearDropMarkers();
              void this.landFolderFromLibrary(item.id, event.clientY > rect.top + rect.height / 2, event.altKey);
              return;
            }
            if ((this.draggingBookmark || this.draggingFavorite) && pane === undefined) {
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.clearDropMarkers();
              void this.landFromLibrary(item.id, event.clientY > rect.top + rect.height / 2, { groupId: this.folderOf(item.id), pinned: item.pinned }, event.altKey);
              return;
            }
            if ((this.draggingSplit || this.draggingGroup) && pane === undefined) {
              if (this.draggingGroup && this.folderOf(item.id) === this.draggingGroup) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.clearDropMarkers();
              this.dropHere(item.id, event.clientY > rect.top + rect.height / 2, { groupId: this.folderOf(item.id), pinned: item.pinned });
              return;
            }
            if (!this.dragging || this.dragging === item.id) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = row.getBoundingClientRect();
            const after = event.clientY > rect.top + rect.height / 2;
            const dragging = this.dragging;
            const intoSplit = row.classList.contains('drop-into');
            this.clearDropMarkers();
            if (intoSplit) {
              // Dropped onto the tab itself: the two become a split, the target on the left.
              this.actions.dragItem(null);
              this.actions.splitWith(item.id, dragging);
              return;
            }
            if (pane !== undefined && groupIds) {
              const from = groupIds.indexOf(dragging);
              void this.ensureShown(item.id).then(() => {
                if (from !== -1) this.actions.swapPanes(from, pane);
                else if (groupIds.length < MAX_PANES) this.actions.insertPane(pane, dragging, 'auto'); // the row's pane splits along its longer side
                else this.actions.assignPane(pane, dragging);
              });
              return;
            }
            // Within a place of the right sidebar that keeps an order by hand: moved there, nothing else changes.
            if (this.orderDropOn(row, after)) return;
            // The tab lands here and takes this place's folder and pinned state (leaving its split if it was in one).
            this.dropHere(item.id, after, { groupId: this.folderOf(item.id), pinned: item.pinned });
          },
          click: (event) => {
            this.kbdKey = item.id;
            // A press of the pointer (not Enter on the cursor's row, which arrives here as a click too).
            if (event.detail > 0) this.cursorLive = false;
            if (active && item.kind === 'web' && item.pinned && item.pinnedUrl && item.url !== item.pinnedUrl) {
              void api.invoke('item:open-url', { input: item.pinnedUrl, itemId: item.id, background: false }).catch(this.actions.report);
              return;
            }
            // A helper (no transcript of its own) opens no empty conversation: its lead's, at its call.
            const helper = item.kind === 'agent' ? state.tasks.find((one) => one.threadId === item.threadId && one.subagent === true) : undefined;
            const lead = helper ? Object.values(state.snapshot?.items ?? {}).find((one) => one.kind === 'agent' && one.threadId === helper.parent) : undefined;
            if (lead) {
              this.actions.showHelper(lead.id, item.title);
              return;
            }
            // In the right sidebar a project's tab is shown here, whichever space held it.
            if (this.side === 'right') this.actions.showProjectItem(item.id);
            else this.actions.activateItem(item.id);
          },
          dblclick: () => {
            this.editingItem = item.id;
            this.render(this.store.state);
          },
          auxclick: (event) => {
            if (event.button === 1) this.actions.closeItem(item.id);
          },
          mouseenter: () => {
            // A conversation's row brings up where it stands (agentCard); a page's row brings up nothing.
            const card = item.kind === 'agent' && task !== undefined;
            if (!card || active || this.dragging) return;
            // The row was drawn again under a pointer that rests on it: its preview is up, or on its way.
            if (this.previewFor === item.id || this.previewWaits === item.id) return;
            if (this.previewTimer) window.clearTimeout(this.previewTimer);
            this.previewWaits = item.id;
            this.previewTimer = window.setTimeout(() => (card ? this.showAgentCard(item.id) : void this.showPreview(item.id)), 450);
          },
          mouseleave: () => {
            // A row that was taken out to be drawn again did not lose the pointer.
            if (!row.isConnected) return;
            if (this.previewTimer) window.clearTimeout(this.previewTimer);
            this.previewTimer = null;
            this.previewWaits = null;
            this.hidePreview();
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('item:context-menu', { itemId: item.id, ...this.orderMenuOf(row) }).catch(this.actions.report);
          },
        },
      },
      pane !== undefined ? h('span', { class: 'pane-no' }, String(pane + 1)) : null,
      h('span', { class: 'ico' }, (task && ball?.classList.contains('moves') ? this.workMark(ball) : ball) ?? this.itemIcon(item)),
      this.editingItem === item.id
        ? this.itemRename(item)
        : this.editingLabels === item.id && task
          ? this.labelsField(item, task)
          : (said && said.text !== '') || labels.length > 0
            ? h(
                'span',
                { class: 'item-words' },
                h('span', { class: 'label' }, this.itemTitle(item)),
                h(
                  'span',
                  { class: 'item-line' },
                  ...(labels.length > 0 ? [h('span', { class: 'item-labels' }, ...labels.map((label) => h('span', { class: 'item-label' }, label)))] : []),
                  said && said.text !== '' ? h('span', { class: 'item-line-text' }, said.text) : null,
                  // How long it has waited stays whole where the words are cut, and counts on by itself (tickWaits).
                  said && said.since !== null ? h('span', { class: 'item-line-time', dataset: { since: String(said.since) } }, waitedWords(Date.now() - said.since)) : null,
                ),
              )
            : h('span', { class: 'label' }, this.itemTitle(item)),
      folder ? h('span', { class: 'where' }, h('span', {}, folder)) : null,
      this.editingItem === item.id ? null : this.sentMark(item, state),
      trail,
    );
    return row;
  }

  /**
   * At work in the right sidebar: the row's own mark, left of the name, twinkles in its place in its team's colour (a
   * sub-agent's row as well), rather than a second mark at the row's end.
   */
  private workMark(ball: HTMLElement): HTMLElement {
    // In the ball itself: its disc gives way to the twinkle, the grains of what runs below it stay beside it.
    const twk = twinkleMark('At work');
    twk.classList.add('twk-ball');
    const hue = ball.dataset['hue'];
    if (hue !== undefined) twk.style.setProperty('--twk-c', `var(--team-${hue})`);
    ball.classList.add('twinkling');
    ball.append(twk);
    return ball;
  }

  // ----- inline rename (terminal and board rows) ---------------------------------

  /**
   * The name of a tab's row as a field. It is part of the row as the list draws it, so it is
   * there again, with what was typed, after every redraw: the list is drawn again whenever a
   * page loads or a session speaks, and a double click on a row that is not in front redraws
   * the list by activating it.
   */
  private itemRename(item: Item): HTMLElement {
    const current = item.kind === 'web' ? (item.customTitle ?? '') : item.title;
    const shown = current || itemTitle(item);
    const commit = (title: string): void => {
      // Web tabs: an empty name (or the page's own title) clears the custom name.
      if (item.kind === 'web') {
        const next = title === item.title ? '' : title;
        if (next !== (item.customTitle ?? '')) void api.invoke('item:rename', { itemId: item.id, title: next }).catch(this.actions.report);
      } else if (title && title !== item.title) {
        void api.invoke('item:rename', { itemId: item.id, title }).catch(this.actions.report);
        if (item.kind === 'terminal') void api.invoke('agent:rename', { sessionId: item.sessionId, title }).catch(() => undefined);
      }
    };
    const field = this.inlineRename(`item:${item.id}`, shown, commit, () => (this.editingItem = null), 'label', false, item.kind === 'web');
    const input = field.querySelector('input');
    if (input && item.kind === 'web') input.placeholder = item.title;
    return field;
  }

  /**
   * A task kept for later: its agent's figure, grey with the dashed ring of a thing not yet started, its words' first
   * line, and under them where it stands: waiting for a press (▷ at its end), or starting, or why it could not start
   * (▷ tries once more).
   * A press on the row opens the desk with it; its × takes it out.
   */
  private draftRow(draft: TaskDraft, state: UiState): HTMLElement {
    const title = titleOf(draft.prompt);
    const agent = this.presetName(draft.presetId);
    // Where it begins, as main begins it: the first host that knows the folder; Orca makes no worktree for a chat.
    const host = state.hosts.find((card) => card.enabled && card.roots.includes(draft.folder));
    const where = host && !host.capabilities.worktree ? `in the project, in ${host.name}` : 'in a worktree of its own';
    const failed = (draft.error ?? null) !== null;
    const line = draftLine(draft, agent);
    const classes = ['item', 'draft', 'speaks'];
    if (draft.starting) classes.push('starting');
    if (failed) classes.push('failed');
    const start = (event: Event): void => {
      event.stopPropagation();
      void api.invoke('quick:start', { id: draft.id }).catch(this.actions.report);
    };
    return h(
      'div',
      {
        class: classes.join(' '),
        dataset: { draft: draft.id },
        title: `${draft.prompt.length > 600 ? `${draft.prompt.slice(0, 600)}…` : draft.prompt}\n\n${line}${draft.why ? ` · ${agent} chosen: ${draft.why}` : ''}\nPress to open it on the desk`,
        attrs: { role: 'button', tabindex: '0', 'aria-label': `${title}, kept for later: ${line}. Press to open it on the desk` },
        on: {
          click: (event) => {
            if ((event.target as HTMLElement).closest('button')) return;
            this.actions.openDraft(draft);
          },
          keydown: (event) => {
            if ((event.target as HTMLElement).closest('button')) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              this.actions.openDraft(draft);
            }
          },
        },
      },
      h('span', { class: 'ico' }, agentBall({ level: 'lead', tone: null, state: draft.starting ? 'works' : 'wait', size: 16, key: draft.id, mark: 'draft' })),
      h('span', { class: 'item-words' }, h('span', { class: 'label' }, title), h('span', { class: 'item-line' }, h('span', { class: 'item-line-text' }, line))),
      h(
        'span',
        { class: 'trail' },
        draft.starting ? null : h('button', { class: 'iconbtn sm draft-start', type: 'button', title: failed ? `Try again: ${agent} begins ${where}` : `Start it now: ${agent} begins ${where}`, on: { click: start } }, icon('play', 11)),
        h('button', { class: 'iconbtn sm draft-remove', type: 'button', title: 'Take it out: it is not kept any more', on: { click: (event) => { event.stopPropagation(); void api.invoke('draft:remove', { id: draft.id }).catch(this.actions.report); } } }, icon('x', 11)),
      ),
    );
  }

  /** A task's labels written in its row ("bug, ui"): Return keeps them, Escape leaves them as they were. */
  private labelsField(item: Item, task: { id: string; labels?: string[] }): HTMLElement {
    const commit = (words: string): void => {
      const next = labelsFrom(words);
      if (JSON.stringify(next) !== JSON.stringify(task.labels ?? [])) void api.invoke('task:labels', { taskId: task.id, labels: next }).catch(this.actions.report);
    };
    const field = this.inlineRename(`labels:${item.id}`, (task.labels ?? []).join(', '), commit, () => (this.editingLabels = null), 'label', false, true);
    const input = field.querySelector('input');
    if (input) {
      input.placeholder = 'Labels, with commas: bug, ui';
      input.setAttribute('aria-label', `Labels of ${itemTitle(item)}`);
    }
    return field;
  }

  /** The tab menu's Labels…: the row of that task takes its labels' field. */
  startLabels(itemId: string): void {
    this.editingLabels = itemId;
    this.render(this.store.state);
  }

  // ----- search -----------------------------------------------------------------

  /** `/` in the chrome, or the magnifier: the keyboard in the search field, the panel under it. */
  openFilter(): void {
    this.searching = true;
    this.chipSig = '';
    this.render(this.store.state);
    this.filterInput.focus();
    this.filterInput.select();
  }

  private closeFilter(): void {
    this.filter = NO_FILTER;
    this.byNeed = false;
    this.byNeedBtn.setAttribute('aria-pressed', 'false');
    this.byNeedBtn.classList.remove('on');
    this.filterInput.value = '';
    this.searching = false;
    this.filterEl.hidden = true;
    this.render(this.store.state);
    this.listEl.focus();
  }

  // ----- the row above the list ------------------------------

  /**
   * The left list's view. A focus on one project (shared/lens.ts) narrows nothing here since the projects stand in the
   * right sidebar: the list shows everything of the space, and the lock is not drawn.
   */
  private lensOf(space: Space | null | undefined): SpaceLens | null {
    return liveLens(space) === null ? null : null;
  }

  private inLens(item: Item, lens: SpaceLens | null, space: Space | null | undefined): boolean {
    return inLens(item, lens, space);
  }

  private setLens(lens: SpaceLens | null): void {
    const space = this.store.activeSpace();
    if (!space) return;
    this.closeOrders();
    void api.invoke('space:lens', { spaceId: space.id, lens: lens ? { kind: 'project', groupId: lens.groupId } : null }).catch(this.actions.report);
  }

  /**
   * The search row's state: the panel under it while the search is in use, the magnifier on, and at the row's start the lock
   * of a focus on one project (its folder's menu set it; a press opens it), with the project's sign and the bead of its most
   * urgent tab, no count. Drawn again only when what it shows changes (a press is never lost); the keyboard stays.
   */
  private drawLensRow(space: Space | null | undefined, all: readonly Item[], facts: ReadonlyMap<string, TabFacts>): void {
    if (filterOn(this.filter) || this.byNeed) this.searching = true;
    // No chips under the field: the search is its words.
    this.filterEl.hidden = true;
    this.lensRow.classList.toggle('on', this.searching);
    this.searchBtn.classList.toggle('on', this.searching);
    this.searchBtn.setAttribute('aria-pressed', String(this.searching));
    this.searchBtn.title = this.searching ? 'End the search' : 'Search tabs';
    this.searchBtn.setAttribute('aria-label', this.searchBtn.title);
    const lens = this.lensOf(space);
    const focus = lens ? (space?.groups.find((group) => group.id === lens.groupId) ?? null) : null;
    const held = focus ? all.filter((item) => !item.pinned && this.inLens(item, lens, space)).map((item) => item.id) : [];
    let bead: string | null = null;
    for (const need of ['calls', 'works', 'review'] as const) {
      if (bead === null && held.some((id) => facts.get(id)?.traits.has(need))) bead = need === 'calls' ? 'waits' : need;
    }
    const focusMark = focus?.root ? projectMarkKey(this.store.state.projectIcons[focus.root]) : '';
    const sig = JSON.stringify([focus?.id ?? null, focus?.name ?? null, focusMark, bead]);
    if (sig === this.lensSig) return;
    this.lensSig = sig;
    if (focus) this.closeOrders();
    const back = document.activeElement instanceof HTMLElement && this.focusChip.contains(document.activeElement);
    this.focusChip.hidden = focus === null;
    this.focusChip.replaceChildren(
      ...(focus
        ? [
            h(
              'button',
              {
                class: 'fchip lens-chip lens-focus on',
                type: 'button',
                title: `Only “${focus.name}” · press to show everything`,
                dataset: { lens: 'focus', part: 'focus' },
                attrs: { 'aria-pressed': 'true', 'aria-label': `Focus on ${focus.name}` },
                on: { click: () => this.setLens(null) },
              },
              // Shut at rest; open under the pointer or the keyboard: what a press does.
              h('span', { class: 'lens-lock' }, icon('lock', 13), icon('unlock', 13)),
              projectMarkOf(this.store.state.projectIcons, focus.root, 13),
              bead ? h('span', { class: `bead ${bead}`, attrs: { 'aria-hidden': 'true' } }) : null,
            ),
          ]
        : []),
    );
    if (back) this.focusChip.querySelector<HTMLElement>('button')?.focus();
  }

  /** The sidebar's menu of new things (main draws it): a right-click on the sidebar or a rule, or a press on the +. */
  private openNewMenu(x: number, y: number, section: SectionName | null): void {
    void api.invoke('sidebar:menu', { x, y, section }).catch(this.actions.report);
  }

  /** A bookmark folder is named where the bookmarks are (the menu of their rule): the section unfolds for it. */
  newBookmarkFolder(): void {
    const taken = new Set((this.store.state.snapshot?.bookmarks ?? []).map((b) => b.folder ?? ''));
    let name = 'New folder';
    for (let i = 2; taken.has(name) || this.pendingFolders.has(name); i++) name = `New folder ${i}`;
    this.editingFolder = name;
    this.unfold('bookmarks');
    this.render(this.store.state);
  }

  /**
   * The ordinary section's tools, at the right end of its rule: the broom, which closes the ordinary pages that section
   * shows, and the order it is shown in. Drawn again only when what they show changes; the keyboard stays where it was.
   */
  private drawRestTools(space: Space | null | undefined): void {
    const order = space?.order ?? 'arranged';
    const sweep = this.sweepIds.length;
    const sig = JSON.stringify([sweep, order, this.orderPop !== null]);
    if (sig === this.restToolsSig) return;
    this.restToolsSig = sig;
    const at = document.activeElement instanceof HTMLElement && this.restTools.contains(document.activeElement) ? (document.activeElement.closest<HTMLElement>('[data-part]')?.dataset['part'] ?? null) : null;
    this.restTools.replaceChildren(
      h(
        'button',
        {
          class: 'iconbtn lens-tool lens-sweep',
          type: 'button',
          title: sweep === 0 ? 'No ordinary pages to close here' : 'Close the ordinary pages · pinned tabs, favorites, splits, your own folders, and what is not a page stay',
          dataset: { part: 'sweep' },
          attrs: { 'aria-label': sweep === 0 ? 'No ordinary pages to close here' : 'Close the ordinary pages', ...(sweep === 0 ? { 'aria-disabled': 'true' } : {}) },
          on: { click: () => this.closeOrdinary() },
        },
        icon('broom', 13),
      ),
      h(
        'button',
        {
          class: `iconbtn lens-tool lens-sort${order !== 'arranged' ? ' on' : ''}`,
          type: 'button',
          title: order === 'arranged' ? `Sort: ${ORDER_SAYS[order]}` : `Sort: ${ORDER_SAYS[order]} · dragging a row returns to ${ORDER_SAYS.arranged}`,
          dataset: { part: 'sort', order },
          attrs: {
            'aria-label': order === 'arranged' ? `Sort: ${ORDER_SAYS[order]}` : `Sort: ${ORDER_SAYS[order]}. Dragging a row returns to ${ORDER_SAYS.arranged}`,
            'aria-haspopup': 'menu',
            'aria-expanded': String(this.orderPop !== null),
          },
          on: { click: () => (this.orderPop ? this.closeOrders(true) : this.showOrders()) },
        },
        orderGlyph(order === 'arranged' ? null : order, 13),
      ),
    );
    if (at) this.restTools.querySelector<HTMLElement>(`[data-part="${at}"]`)?.focus();
  }

  /**
   * The broom: asks first, then the ordinary pages the list shows close (main asks each page as a close by hand does);
   * Undo in the toast as well.
   */
  private closeOrdinary(): void {
    const space = this.store.activeSpace();
    const ids = [...this.sweepIds];
    if (!space) return;
    // Nothing it would close: a press says so, unless the line of the last sweep with its Undo is up (it says why,
    // and Undo is worth more than a second line).
    if (ids.length === 0) {
      if (!this.store.state.toastUndo) this.actions.report('No ordinary pages to close here');
      return;
    }
    const n = ids.length;
    void confirmed(
      destroyQuestion({
        icon: 'trash',
        title: `Close ${n} ordinary ${n === 1 ? 'page' : 'pages'}?`,
        detail: 'Pinned tabs, favorites, splits, your own folders, and what is not a page stay. Undo brings them back.',
        deed: `Close ${n} ${n === 1 ? 'Page' : 'Pages'}`,
      }),
      () => this.restTools.querySelector<HTMLElement>('.lens-sweep'),
    ).then((yes) => {
      if (!yes) return;
      void api
        .invoke('pages:close-ordinary', { spaceId: space.id, itemIds: ids })
        .then(({ closeId, count }) => {
          if (closeId) this.actions.closedPages(closeId, count);
        })
        .catch(this.actions.report);
    });
  }

  /** The orders, as shapes in a small menu under their button: a press chooses and closes it. */
  private showOrders(): void {
    const space = this.store.activeSpace();
    if (!space || this.lensOf(space)?.kind === 'project') return;
    this.closeOrders();
    const pop = h('div', { class: 'order-pop', attrs: { role: 'menu', 'aria-label': 'Sort the list' } });
    for (const one of LIST_ORDERS) {
      const on = one === space.order;
      pop.append(
        h(
          'button',
          {
            class: `order-opt${on ? ' on' : ''}`,
            type: 'button',
            title: one === 'arranged' ? `${ORDER_SAYS[one]} · the order you dragged` : one === 'kind' ? `${ORDER_SAYS[one]} · pages, agents, terminals, boards` : `${ORDER_SAYS[one]} · by when each was last in front`,
            dataset: { order: one },
            attrs: { role: 'menuitemradio', 'aria-checked': String(on), 'aria-label': ORDER_SAYS[one], tabindex: '-1' },
            on: { click: () => this.setOrder(one) },
          },
          orderGlyph(one, 15),
        ),
      );
    }
    pop.addEventListener('keydown', (event) => {
      const options = [...pop.querySelectorAll<HTMLElement>('.order-opt')];
      const at = options.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeOrders(true);
      } else if (event.key === 'Tab') {
        this.closeOrders();
      } else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (at + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
        options[next]?.focus();
      }
    });
    // Beside its button on the ordinary section's rule: under it when there is room, else above it (the rule may stand
    // anywhere in the list).
    this.el.appendChild(pop);
    this.orderPop = pop;
    const button = this.restTools.querySelector<HTMLElement>('.lens-sort');
    button?.setAttribute('aria-expanded', 'true');
    const side = this.el.getBoundingClientRect();
    const anchor = button?.getBoundingClientRect() ?? side;
    const height = pop.getBoundingClientRect().height;
    const below = anchor.bottom + 4 + height <= side.bottom - 8;
    pop.style.top = `${Math.max(8, below ? anchor.bottom + 4 - side.top : anchor.top - 4 - height - side.top)}px`;
    // Opened by a key, it is simply there; by the pointer it settles in from its button.
    if (!keyboardDriven()) enter(pop, 0, 4);
    (pop.querySelector<HTMLElement>('.order-opt.on') ?? pop.querySelector<HTMLElement>('.order-opt'))?.focus();
    window.setTimeout(() => document.addEventListener('pointerdown', this.onOrdersOutside, true), 0);
  }

  /** Closes the orders' menu; `back`: the keyboard returns to its button. */
  private closeOrders(back = false): void {
    if (!this.orderPop) return;
    document.removeEventListener('pointerdown', this.onOrdersOutside, true);
    this.orderPop.remove();
    this.orderPop = null;
    const button = this.restTools.querySelector<HTMLElement>('.lens-sort');
    button?.setAttribute('aria-expanded', 'false');
    if (back) button?.focus();
  }

  private onOrdersOutside = (event: PointerEvent): void => {
    if ((event.target as HTMLElement | null)?.closest?.('.order-pop, .lens-sort')) return;
    this.closeOrders();
  };

  /** The list in another order: a view, the arranged order underneath stays (main keeps it per space). */
  private setOrder(order: ListOrder): void {
    const space = this.store.activeSpace();
    this.closeOrders(true);
    if (!space) return;
    // Chosen now, it reads the times as they are now, wherever the pointer is.
    this.times = { ...(this.store.state.snapshot?.lastActive ?? {}) };
    void api.invoke('space:order', { spaceId: space.id, order }).catch(this.actions.report);
  }

  /**
   * The open list's top level in the space's order (shared/list-order.ts): the projects' shelf in it, then the rest in it
   * (by kind, the projects keep theirs: they are all of one kind). A folder and a split move as a whole and keep their
   * own order. Returns the tabs in the order to draw them and, by kind, where each kind begins (its head's tab).
   */
  private ordered(open: readonly Item[], order: ListOrder, space: Space, facts: ReadonlyMap<string, TabFacts>): { walk: Item[]; heads: Map<string, { kind: MemberKind; count: number }> } {
    const members: Array<ListMember & { items: Item[]; project: boolean }> = [];
    const byKey = new Map<string, (typeof members)[number]>();
    for (const item of open) {
      const split = space.splits.find((one) => one.itemIds.includes(item.id));
      const groupId = space.groupOf[split ? split.id : item.id];
      const group = groupId !== undefined ? space.groups.find((one) => one.id === groupId) : undefined;
      const key = group ? `group:${group.id}` : split ? `split:${split.id}` : item.id;
      let member = byKey.get(key);
      if (!member) {
        member = { key, ids: [], items: [], kind: group ? 'folder' : split ? 'split' : (facts.get(item.id)?.kind ?? 'web'), project: group !== undefined && group.root !== null };
        byKey.set(key, member);
        members.push(member);
      }
      member.items.push(item);
      (member.ids as string[]).push(item.id);
    }
    // The order is a tool of the ordinary section (it stands on that section's rule): the projects keep theirs.
    const upper = orderMembers(
      members.filter((member) => member.project),
      'arranged',
      this.times,
    );
    const lower = orderMembers(
      members.filter((member) => !member.project),
      order,
      this.times,
    );
    const heads = new Map<string, { kind: MemberKind; count: number }>();
    if (order === 'kind') {
      const begun = new Map<MemberKind, { kind: MemberKind; count: number }>();
      for (const member of lower) {
        let head = begun.get(member.kind);
        if (!head) {
          head = { kind: member.kind, count: 0 };
          begun.set(member.kind, head);
          // The pages come first, right under the ordinary section's rule, whose sign is the globe already.
          if (!(begun.size === 1 && member.kind === 'web')) heads.set(member.items[0]!.id, head);
        }
        head.count += member.items.length;
      }
    }
    return { walk: [...upper, ...lower].flatMap((member) => member.items), heads };
  }

  /** Where a kind begins in the order by kind: its sign and a hairline, its name and count for a screen reader and the pointer. */
  private kindHead(kind: MemberKind): HTMLElement {
    const glyph = kind === 'web' ? icon('globe', 12) : kind === 'split' ? icon('columns', 12) : kind === 'folder' ? folderGlyph(12) : kindTile(kind, 13);
    return h('div', { class: 'kind-head', title: MEMBER_SAYS[kind], dataset: { kind }, attrs: { role: 'separator', 'aria-label': MEMBER_SAYS[kind] } }, h('span', { class: 'kind-sign' }, glyph));
  }

  /**
   * The list arranged by need (Claude Code's agent view grouped by state, Paseo's by status, T3 Code's sections): what
   * needs the user, what works, what waits for review, then the rest, each section headed by its bead and a count (its
   * name is its tooltip). A split stands whole, where its most urgent tab stands. Folders wait until the arrangement
   * ends; rows are not dragged in it (an order by need is not the list's order).
   */
  private drawByNeed(open: readonly Item[], facts: readonly TabFacts[], splitOf: (id: string) => Split | undefined, activeId: string | null, inLayout: ReadonlySet<string>, state: UiState): HTMLElement[] {
    const out: HTMLElement[] = [];
    const traits = new Map(facts.map((one) => [one.id, one.traits]));
    const NEEDS = ['calls', 'works', 'review'] as const;
    const need = (id: string): number => {
      const has = traits.get(id);
      const at = NEEDS.findIndex((one) => has?.has(one));
      return at < 0 ? NEEDS.length : at;
    };
    const sections: SidebarEntry[][] = [[], [], [], []];
    const placed = new Set<string>();
    for (const item of open) {
      const split = splitOf(item.id);
      if (split) {
        if (placed.has(split.id)) continue;
        placed.add(split.id);
        sections[Math.min(...split.itemIds.map(need))]!.push({ kind: 'split', split });
      } else sections[need(item.id)]!.push({ kind: 'item', item });
    }
    const heads = [
      { says: TRAIT_SAYS.calls, glyph: () => h('span', { class: 'bead waits' }) },
      { says: TRAIT_SAYS.works, glyph: () => h('span', { class: 'bead works' }) },
      { says: TRAIT_SAYS.review, glyph: () => h('span', { class: 'bead review' }) },
      { says: 'The rest', glyph: () => h('span', { class: 'need-rest' }) },
    ];
    sections.forEach((entries, index) => {
      if (entries.length === 0) return;
      const head = heads[index]!;
      out.push(h('div', { class: 'need-head', title: head.says, attrs: { role: 'heading', 'aria-level': '3', 'aria-label': head.says } }, head.glyph()));
      for (const entry of entries) {
        for (const row of entry.kind === 'split' ? this.splitRows(entry.split, activeId, state) : [this.itemRow(entry.item, entry.item.id === activeId, inLayout.has(entry.item.id), state)]) {
          for (const one of [row, ...row.querySelectorAll<HTMLElement>('[draggable]')]) one.removeAttribute('draggable');
          out.push(row);
        }
      }
    });
    return out;
  }

  /** What the filter knows of a tab: its kind, what it needs or does now, and the words it may be found by. */
  private factsOf(item: Item, state: UiState, copies: ReadonlySet<string>): TabFacts {
    const task = taskOfItem(state.tasks, item);
    const traits = new Set<TabTrait>();
    // A path is found by its last two parts: every path holds the home folder's name, and that finds everything.
    const tail = (place: string | null | undefined): string => (place ? place.split('/').filter(Boolean).slice(-2).join('/') : '');
    const words: string[] = [itemTitle(item)];
    const kind: TabKind = item.kind === 'web' ? 'web' : item.kind === 'agent' || (item.kind === 'terminal' && task) ? 'agent' : item.kind === 'terminal' ? 'terminal' : 'board';
    if (task) {
      const { bead } = taskStateIn(state, task);
      // Asleep, it calls for nobody until it wakes (threadCalls).
      if ((bead === 'waits' || bead === 'failed') && this.asleep(task, state) === null) traits.add('calls');
      if (bead === 'works') traits.add('works');
      if (bead === 'review') traits.add('review');
      const thread = task.threadId ? state.threads.find((one) => one.id === task.threadId) : undefined;
      words.push(task.title, task.branch ?? '', task.pull ? `#${task.pull.number}` : '', thread?.lastSaid ?? '', ...(task.labels ?? []));
    } else if (item.kind === 'agent') {
      const thread = state.threads.find((one) => one.id === item.threadId);
      if (thread && threadCalls(thread)) traits.add('calls');
      if (thread && (thread.status === 'working' || thread.status === 'starting')) traits.add('works');
      words.push(thread?.lastSaid ?? '');
    }
    if (item.kind === 'web') {
      words.push(item.url);
      if (state.asking.includes(item.id)) traits.add('calls');
      if (item.audible && !item.muted) traits.add('playing');
      if (item.asleep) traits.add('asleep');
      if (copies.has(item.id)) traits.add('duplicate');
    }
    if (item.kind === 'terminal') {
      words.push(tail(item.cwd));
      if (!task && sessionsOf(item).some((sessionId) => state.attention.includes(sessionId))) traits.add('calls');
    }
    if (item.kind === 'agent') words.push(tail(item.cwd));
    if (item.kind === 'board') words.push(tail(item.path));
    return { id: item.id, kind, traits, words: words.filter((word) => word !== ''), ...(task?.labels?.length ? { labels: task.labels } : {}) };
  }

  /**
   * The chips under the field: each kind and each trait the space has (a chip for nothing is not drawn; one that is on
   * stays, to be turned off), as its shape and a count, no words (its name is its tooltip). Kinds show only where the
   * space holds more than one. When "open twice" is on, one press closes the extra copies (the one in front, else the
   * first, stays).
   */
  private drawChips(facts: readonly TabFacts[], shown: readonly Item[]): void {
    if (this.filterEl.hidden) return;
    // What a filter shows can be put away together: the pages and the boards (what main can open again), into a folder
    // of their own or closed, with an Undo. Conversations and terminals stay where they are.
    const together = shown.filter((item) => item.kind === 'web' || item.kind === 'board').map((item) => item.id);
    const counts = filterCounts(facts);
    const kinds = TAB_KINDS.filter((kind) => counts.kinds[kind] > 0 || this.filter.kinds.includes(kind));
    const shownKinds = kinds.filter((kind) => counts.kinds[kind] > 0).length > 1 || this.filter.kinds.length > 0 ? kinds : [];
    const traits = TAB_TRAITS.filter((trait) => counts.traits[trait] > 0 || this.filter.traits.includes(trait));
    const tidy = this.filter.traits.includes('duplicate') && this.extraCopies.length > 0 ? this.extraCopies.length : 0;
    const sig = JSON.stringify([shownKinds.map((kind) => [kind, counts.kinds[kind]]), traits.map((trait) => [trait, counts.traits[trait]]), this.filter.kinds, this.filter.traits, tidy, together, [...counts.labels], this.filter.labels]);
    if (sig === this.chipSig) return;
    this.chipSig = sig;
    const focused = (document.activeElement as HTMLElement | null)?.closest?.('.fchip') as HTMLElement | null;
    const back = focused && this.filterChips.contains(focused) ? focused.dataset['chip'] : undefined;
    const glyphOfKind = (kind: TabKind): Node => (kind === 'web' ? icon('globe', 13) : kindTile(kind, 13));
    const glyphOfTrait = (trait: TabTrait): Node => {
      if (trait === 'calls') return h('span', { class: 'bead waits' });
      if (trait === 'works') return h('span', { class: 'bead works' });
      if (trait === 'review') return h('span', { class: 'bead review' });
      return icon(trait === 'playing' ? 'volume' : trait === 'asleep' ? 'moon' : 'copy', 12);
    };
    const chip = (key: string, on: boolean, says: string, count: number, glyph: Node, press: () => void): HTMLElement =>
      h(
        'button',
        { class: `fchip${on ? ' on' : ''}`, title: says, dataset: { chip: key }, attrs: { 'aria-pressed': String(on), 'aria-label': says }, on: { click: press } },
        glyph,
      );
    const set = (patch: Partial<TabFilter>): void => {
      this.filter = { ...this.filter, ...patch };
      this.render(this.store.state);
    };
    clear(this.filterChips);
    // Kinds, then needs: two groups that wrap whole at a narrow width, the space between them their divider.
    const group = (chips: HTMLElement[]): void => {
      if (chips.length > 0) this.filterChips.appendChild(h('div', { class: 'fchip-group' }, ...chips));
    };
    group(shownKinds.map((kind) => chip(`k:${kind}`, this.filter.kinds.includes(kind), KIND_SAYS[kind], counts.kinds[kind], glyphOfKind(kind), () => set({ kinds: toggled(this.filter.kinds, kind) }))));
    // The tasks' labels, a chip each (the user's own words to sort by), after the kinds and the needs.
    const labelChips = [...new Set([...counts.labels.keys(), ...this.filter.labels])].sort((a, b) => a.localeCompare(b));
    group(
      labelChips.map((label) =>
        h(
          'button',
          { class: `fchip label${this.filter.labels.includes(label) ? ' on' : ''}`, title: `Labelled “${label}”`, dataset: { chip: `l:${label}` }, attrs: { 'aria-pressed': String(this.filter.labels.includes(label)), 'aria-label': `Labelled ${label}` }, on: { click: () => set({ labels: toggled(this.filter.labels, label) }) } },
          h('span', { class: 'fchip-label' }, label),
        ),
      ),
    );
    group(traits.map((trait) => chip(`t:${trait}`, this.filter.traits.includes(trait), TRAIT_SAYS[trait], counts.traits[trait], glyphOfTrait(trait), () => set({ traits: toggled(this.filter.traits, trait) }))));
    if (tidy > 0) {
      const says = `Close ${tidy} extra ${tidy === 1 ? 'copy' : 'copies'}`;
      this.filterChips.appendChild(
        h(
          'button',
          {
            class: 'fchip tidy',
            title: 'Keeps one tab of each page: the one in front, else the first',
            dataset: { chip: 'tidy' },
            on: {
              // Asks first, as the broom does: copies close for good, with no Undo of their own.
              click: (event) => {
                const ids = [...this.extraCopies];
                const button = event.currentTarget as HTMLElement;
                const n = ids.length;
                void confirmed(
                  destroyQuestion({
                    icon: 'copy',
                    title: `Close ${n} extra ${n === 1 ? 'copy' : 'copies'}?`,
                    detail: 'One tab of each page stays: the one in front, else the first.',
                    deed: `Close ${n} ${n === 1 ? 'Tab' : 'Tabs'}`,
                  }),
                  () => (button.isConnected ? button : null),
                ).then((yes) => {
                  if (yes) for (const id of ids) this.actions.closeItem(id);
                });
              },
            },
          },
          icon('x', 11),
          h('span', {}, says),
        ),
      );
    }
    if (together.length >= 2 && tidy === 0) {
      // The folder is named for what the filter asks: its words, else its chips' names.
      const name = (this.filter.text.trim() || [...this.filter.kinds.map((kind) => KIND_SAYS[kind]), ...this.filter.traits.map((trait) => TRAIT_SAYS[trait])].join(' · ')).slice(0, 64);
      const ids = [...together];
      const others = shown.length - ids.length;
      const stay = others > 0 ? ` (${others} ${others === 1 ? 'conversation or terminal stays' : 'conversations or terminals stay'})` : '';
      this.filterChips.appendChild(
        h(
          'div',
          { class: 'fchip-group together' },
          h(
            'button',
            {
              class: 'fchip act',
              title: `Puts the ${ids.length} pages and boards shown into a new folder, “${name}”${stay}`,
              dataset: { chip: 'folder' },
              attrs: { 'aria-label': `Put ${ids.length} into a folder` },
              on: {
                click: () =>
                  void (async () => {
                    const { groupId } = await api.invoke('group:create', { itemId: ids[0]!, name });
                    for (const id of ids.slice(1)) await api.invoke('group:add', { itemId: id, groupId });
                  })().catch((error: unknown) => this.actions.report(error)),
              },
            },
            icon('folderPlus', 13),
            h('span', {}, 'Folder'),
          ),
          h(
            'button',
            {
              class: 'fchip act',
              title: `Closes the ${ids.length} pages and boards shown; Undo brings them back${stay}`,
              dataset: { chip: 'close' },
              attrs: { 'aria-label': `Close ${ids.length}` },
              on: {
                click: () => {
                  for (const id of ids) this.actions.closeItem(id);
                  this.actions.closedTogether(ids.length);
                },
              },
            },
            icon('x', 11),
            h('span', {}, `Close ${ids.length}`),
          ),
        ),
      );
    }
    this.filterChips.hidden = this.filterChips.childElementCount === 0;
    if (back) this.filterChips.querySelector<HTMLElement>(`.fchip[data-chip="${CSS.escape(back)}"]`)?.focus();
  }

  /**
   * Visible rows in reading order, as the list shows them: the projects, the bookmarks and their folders, the pinned rows,
   * the rest. Headers count as rows; a split's row counts as one stop with a cell for each pane (`moveCursor`).
   */
  private rows(): HTMLElement[] {
    return [...this.listEl.querySelectorAll<HTMLElement>('.item, .tab-group-head, .pane-cell, .bmk, .bmk-folder, .parch-row')].filter((row) => row.getClientRects().length > 0);
  }

  private keyOf(row: HTMLElement): string {
    if (row.dataset['id']) return row.dataset['id'];
    if (row.classList.contains('bmk-folder')) return `bookmark-folder:${row.dataset['path'] ?? ''}`;
    const block = row.closest<HTMLElement>('.tab-group');
    if (block && !block.dataset['group'] && block.dataset['tray']) return `tray:${block.dataset['tray']}`;
    return block?.dataset['group'] ? `group:${block.dataset['group']}${block.dataset['hostView'] ? `@${block.dataset['hostView']}` : ''}` : '';
  }

  private applyCursor(): void {
    for (const el of this.el.querySelectorAll('.kbd')) el.classList.remove('kbd');
    const focused = document.activeElement;
    if (!this.kbdKey || !this.cursorLive || (focused !== this.listEl && focused !== this.pinnedEl)) return;
    const row = this.rows().find((r) => this.keyOf(r) === this.kbdKey);
    row?.classList.add('kbd');
  }

  /**
   * ↑ ↓ go from row to row. A split's row is one stop: the cursor comes to its pane in front (else its first) and leaves
   * it for the row above or below; ← → go from pane to pane inside it.
   */
  private moveCursor(delta: number): void {
    const rows = this.rows();
    if (rows.length === 0) return;
    const index = rows.findIndex((r) => this.keyOf(r) === this.kbdKey);
    const splitRow = (row: HTMLElement | undefined): Element | null => row?.closest('.panes-row') ?? null;
    const from = index === -1 ? null : splitRow(rows[index]);
    let next = index === -1 ? (delta > 0 ? 0 : rows.length - 1) : index + delta;
    while (from && rows[next] && splitRow(rows[next]) === from) next += delta;
    next = Math.max(0, Math.min(rows.length - 1, next));
    let target = rows[next]!;
    const into = splitRow(target);
    if (into && into !== from) target = into.querySelector<HTMLElement>('.pane-cell.active') ?? into.querySelector<HTMLElement>('.pane-cell') ?? target;
    this.kbdKey = this.keyOf(target);
    this.cursorLive = true;
    this.applyCursor();
    target.scrollIntoView({ block: 'nearest' });
  }

  /** ↑ ↓ move, Enter opens (or toggles a header), → expands, ← collapses (or jumps to the folder); in a split's row ← → go from pane to pane. */
  private onListKey(event: KeyboardEvent): void {
    // A field takes its own keys, and so does a rule's button (Return there folds its section, not the cursor's row).
    if ((event.target as HTMLElement).closest('input, .side-rule')) return;
    const row = this.rows().find((r) => this.keyOf(r) === this.kbdKey) ?? null;
    // The row's menu (Move Up and Move Down among what it offers), from the keyboard: the menu key, or ⇧F10.
    if (row && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
      event.preventDefault();
      this.menuByKey = true;
      const box = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.round(box.left + 24), clientY: Math.round(box.bottom - 2) }));
      this.menuByKey = false;
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        this.moveCursor(event.key === 'ArrowDown' ? 1 : -1);
        return;
      case 'Enter':
        if (!row) return;
        event.preventDefault();
        if (row.matches('.item, .pane-cell, .bmk')) row.click();
        // An Archived row: Return is its Unarchive (a project still in the list has none).
        else if (row.matches('.parch-row')) row.querySelector<HTMLElement>('.parch-unarchive')?.click();
        else row.querySelector<HTMLElement>('.name')?.parentElement?.click();
        return;
      case 'ArrowRight':
      case 'ArrowLeft': {
        if (!row) return;
        const wantOpen = event.key === 'ArrowRight';
        // Inside a split's row: the next or the previous pane.
        if (row.classList.contains('pane-cell')) {
          event.preventDefault();
          const cells = [...(row.closest('.panes-row')?.querySelectorAll<HTMLElement>('.pane-cell') ?? [])];
          const next = cells[cells.indexOf(row) + (wantOpen ? 1 : -1)];
          if (next) {
            this.kbdKey = this.keyOf(next);
            this.cursorLive = true;
            this.applyCursor();
          }
          return;
        }
        // A bookmark folder opens and folds as a folder of tabs does.
        if (row.classList.contains('bmk-folder')) {
          event.preventDefault();
          if (row.classList.contains('collapsed') === wantOpen) void api.invoke('bookmark:folder-toggle', { folder: row.dataset['path'] ?? '' }).catch(this.actions.report);
          return;
        }
        const block = row.closest<HTMLElement>('.tab-group');
        if (!block) return;
        event.preventDefault();
        const collapsed = block.classList.contains('collapsed');
        const isHeader = !row.classList.contains('item');
        if (!isHeader && !wantOpen) {
          // ← on a row inside a block: jump to the block's header.
          const head = block.querySelector<HTMLElement>('.tab-group-head');
          if (head) {
            this.kbdKey = this.keyOf(head);
            this.cursorLive = true;
            this.applyCursor();
          }
          return;
        }
        // A project's head in a host's section folds in that section only.
        const hostOfBlock = HOST_IDS.find((one) => one === block.dataset['host']);
        if (isHeader && collapsed === wantOpen && block.dataset['group']) void api.invoke('group:toggle', { groupId: block.dataset['group'], ...(hostOfBlock ? { hostId: hostOfBlock } : {}) }).catch(this.actions.report);
        return;
      }
      case 'Escape':
        this.kbdKey = null;
        this.applyCursor();
        // On the right, Escape in the list ends its search as it does in the field.
        if (this.side === 'right' && filterOn(this.filter)) {
          this.closeProjectSearch();
          return;
        }
        // The focus on a project ends: the list shows everything again.
        if (this.lensOf(this.store.activeSpace())?.kind === 'project') this.setLens(null);
        return;
      default:
        return;
    }
  }

  /** Drag mode ended without the source's own dragend (it was re-rendered or the drag was cancelled): forget every drag. */
  cancelDrag(): void {
    this.dragging = null;
    this.orderDrag = null;
    this.draggingSplit = null;
    this.draggingGroup = null;
    this.draggingBookmark = null;
    this.draggingFolder = null;
    this.draggingSpace = null;
    this.draggingFavorite = null;
    this.clearDropMarkers();
    this.markBookmarkSpot(null);
    this.openEl.classList.remove('drop-end');
    this.el.classList.remove('carrying');
    for (const el of this.el.querySelectorAll('.dragging, .drop, .drop-target')) el.classList.remove('dragging', 'drop', 'drop-target');
    for (const el of this.spacesEl.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
  }

  // ----- from one space to the next: the slide and the swipe ---------

  /**
   * How far (px, signed) the page of the space `to` slides in: from the right when it stands
   * after the one that was open, from the left when it stands before it. 0 when nothing moves:
   * the pointer did not ask on the strip (a key, a menu, another window did), motion is turned
   * down, or the sidebar is not on screen.
   */
  private slideFor(spaces: Space[], from: string, to: string): number {
    const asked = performance.now() - this.slideAsked < 800;
    this.slideAsked = 0;
    if (!asked || prefersReducedMotion() || !this.store.state.sidebarVisible) return 0;
    const a = spaces.findIndex((s) => s.id === from);
    const b = spaces.findIndex((s) => s.id === to);
    return a === -1 || b === -1 ? 0 : (b > a ? 1 : -1) * this.stageEl.clientWidth;
  }

  /** Before the page is drawn for another space: what it shows now stays behind as a picture of itself, to slide out. */
  private leaveGhost(): void {
    this.dropGhost();
    this.ghost = leavePicture(this.pageEl, this.stageEl, {
      className: 'space-ghost',
      scrolled: '.list',
      // The tiles kept in every space do not leave: the real ones stand where these were.
      prepare: (copy) => copy.querySelectorAll<HTMLElement>('.fav.every').forEach((tile) => (tile.style.visibility = 'hidden')),
    });
  }

  private dropGhost(): void {
    this.ghost?.remove();
    this.ghost = null;
  }

  /** Ends a slide at once: the picture goes, and what was sliding in stands in its place. */
  private stopSlide(): void {
    this.sliding = null;
    this.dropGhost();
    for (const animation of this.openEl.getAnimations()) animation.cancel();
  }

  /** The new page comes in from `shift` px to the side while the old one leaves the other way; the tiles kept in every space do not move. */
  private slideIn(shift: number): void {
    const start = performance.now();
    this.sliding = { start, shift };
    const ghost = this.ghost;
    if (ghost) {
      const leaving = ghost.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-shift}px)` }], { duration: SLIDE_MS, easing: EASE_OUT, fill: 'forwards' });
      const done = (): void => {
        if (this.ghost === ghost) this.dropGhost();
      };
      leaving.finished.then(done, done);
    }
    for (const el of [...this.favoritesEl.querySelectorAll<HTMLElement>(OWN_TILES), this.openEl]) this.slidePart(el, shift, 0);
    window.setTimeout(() => {
      if (this.sliding?.start === start) this.sliding = null;
    }, SLIDE_MS);
  }

  private slidePart(el: HTMLElement, shift: number, elapsed: number): void {
    el.animate([{ transform: `translateX(${shift}px)` }, { transform: 'translateX(0)' }], { duration: SLIDE_MS, easing: EASE_OUT }).currentTime = elapsed;
  }

  /** Tiles that are drawn again while their space slides in join the slide where it is. */
  private keepSliding(): void {
    const slide = this.sliding;
    if (!slide) return;
    const elapsed = performance.now() - slide.start;
    if (elapsed >= SLIDE_MS) this.sliding = null;
    else for (const el of this.favoritesEl.querySelectorAll<HTMLElement>(OWN_TILES)) this.slidePart(el, slide.shift, elapsed);
  }

  private onWheel(event: WheelEvent): void {
    // A pinch is not a swipe; a strip with more discs than fit scrolls by itself; a field scrolls its text.
    if (event.ctrlKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, .space-colour, .sip')) return;
    if (target.closest('.spaces') && this.spacesEl.scrollWidth > this.spacesEl.clientWidth + 1) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.el.clientWidth : 1;
    const step = this.swipe.feed(event.deltaX * unit, event.deltaY * unit, event.timeStamp);
    if (step === 0) return;
    const snap = this.store.state.snapshot;
    const next = snap?.spaces[snap.spaces.findIndex((s) => s.id === snap.activeSpaceId) + step];
    if (next) this.goToSpace(next.id);
    // Nothing further that way: the page gives a little and comes back.
    else if (!prefersReducedMotion()) this.pageEl.animate([{ transform: `translateX(${-step * 14}px)` }, { transform: 'translateX(0)' }], { duration: SLIDE_MS, easing: EASE_OUT });
  }

  /**
   * The banner says whether the dashboard is in front by its shape: the surface falls and the planet stands whole.
   * The surface glides (220 ms) only when a press of the pointer on the banner a moment ago brought the change; a key,
   * the menu bar, the palette, Escape, another item coming to the front, or Reduce Motion change it at once.
   */
  private setDashInFront(on: boolean): void {
    if (this.dashBtn.classList.contains('on') === on) return;
    const moves = !prefersReducedMotion() && !keyboardDriven() && performance.now() - this.dashPressedAt < 800;
    this.dashPressedAt = 0;
    this.dashBtn.classList.toggle('instant', !moves);
    this.dashBtn.classList.toggle('on', on);
    this.dashBtn.setAttribute('aria-pressed', String(on));
  }

  /** The dashboard's name as Settings keep it (empty: "Dashboard"): on its row, the row's tooltip and its name. */
  setDashboardName(name: string): void {
    this.dashName = cleanDashboardName(name);
    const shown = dashboardName(this.dashName);
    // The default name is not written (the banner says it); a name the user gave is.
    this.dashNameEl.textContent = this.dashName === '' || shown === 'Dashboard' ? '' : shown;
    this.dashBtn.title = `${shown}: start an agent, and see what Mozel and your projects are doing · double-click to rename`;
    this.dashBtn.setAttribute('aria-label', shown);
  }

  /**
   * The dashboard's name typed in place, in a field that stands where the button stood (a field inside a button takes no
   * caret): Return or leaving it keeps the name, Escape gives it up, an empty name is "Dashboard" again. Kept in Settings,
   * so that every window and the next start say it. The row is never drawn again by a redraw, so nothing takes the field.
   */
  renameDashboard(): void {
    if (this.side !== 'left' || this.dashRename) return;
    const shown = dashboardName(this.dashName);
    const input = h('input', { class: 'dash-rename', value: shown, spellcheck: false, attrs: { 'aria-label': 'Name of the dashboard', maxlength: String(DASHBOARD_NAME_MAX), autocomplete: 'off' } });
    // In front while the dashboard is (the row's ground says so), as the button it stands for.
    const field = h('div', { class: `dash-open renaming instant${this.dashBtn.classList.contains('on') ? ' on' : ''}` }, dashBannerArt(), input);
    let finished = false;
    const finish = (keep: boolean, keyboard: boolean): void => {
      if (finished) return;
      finished = true;
      const next = cleanDashboardName(input.value);
      field.replaceWith(this.dashBtn);
      this.dashRename = null;
      if (keyboard) this.dashBtn.focus({ preventScroll: true });
      if (!keep) return;
      const value = next === 'Dashboard' ? '' : next;
      if (value === this.dashName) return;
      this.setDashboardName(value);
      void api.invoke('settings:set', { dashboardName: value }).catch(this.actions.report);
    };
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      // Not let through: the key's press would reach the button that takes the keyboard back, and press it (the
      // dashboard would go away right after its name was given).
      event.preventDefault();
      finish(event.key === 'Enter', true);
    });
    input.addEventListener('blur', () => finish(true, false));
    this.dashRename = field;
    this.dashBtn.replaceWith(field);
    input.focus();
    input.select();
  }

  /** Native menus ask for an inline rename of a group, space, split, bookmark or bookmark folder. */
  startRenameFromMenu(kind: 'group' | 'space' | 'split' | 'bookmark' | 'bookmark-folder', id: string): void {
    if (kind === 'group') this.editingGroup = id;
    else if (kind === 'split') this.editingSplit = id;
    else if (kind === 'space') this.editingSpace = id;
    else if (kind === 'bookmark') {
      this.editingBookmark = id;
      this.unfold('bookmarks');
    } else {
      this.editingFolder = id;
      this.unfold('bookmarks');
    }
    this.render(this.store.state);
  }

  /** What the sidebar is dragging right now, for drop targets outside it (the Bookmarks panel). */
  dragState(): { itemId: string | null; splitId: string | null } {
    return { itemId: this.dragging, splitId: this.draggingSplit };
  }

  /** `allowEmpty`: an emptied field is an answer too (a tab's own name taken away), not a rename given up. */
  private inlineRename(key: string, value: string, commit: (next: string) => void, done: () => void, className = 'label', commitUnchanged = false, allowEmpty = false): HTMLElement {
    const draft = this.renameDraft?.key === key ? this.renameDraft.value : value;
    const input = h('input', { class: 'rename', value: draft, spellcheck: false });
    const wrap = h('span', { class: className }, input);
    let finished = false;
    const finish = (ok: boolean) => {
      if (finished) return;
      finished = true;
      this.renameDraft = null;
      done();
      const next = input.value.trim();
      // Swap the field back to text in place: a full re-render here would replace the element the
      // user is clicking on (blur fires on mousedown), and the click would be lost.
      const taken = ok && (next !== '' || allowEmpty);
      wrap.replaceChildren(document.createTextNode(taken && next ? next : value));
      if (taken && (next !== value || commitUnchanged)) commit(next);
    };
    input.addEventListener('input', () => (this.renameDraft = { key, value: input.value }));
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') finish(true);
      if (event.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => {
      if (input.isConnected && !this.redrawing) finish(true);
    });
    input.addEventListener('click', (event) => event.stopPropagation());
    requestAnimationFrame(() => {
      // (A field that stands in for one the redraw took out has the keyboard and its caret already.)
      if (!input.isConnected || document.activeElement === input) return;
      const hadDraft = this.renameDraft?.key === key;
      input.focus();
      if (!hadDraft) input.select();
    });
    return wrap;
  }

  // ----- hover preview -----------------------------------------------------------

  /** The row of a tab as it is drawn now (rows are made anew at every redraw). */
  private rowOf(itemId: string): HTMLElement | null {
    return this.el.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(itemId)}"]`);
  }

  /**
   * A small card under the row: the last thumbnail main captured, title and host. The row is
   * looked up when the card is due, not when the pointer came: the rows are drawn again whenever
   * a tab changes, and a card that waited for the row it was asked on would never come up while
   * a page loads.
   */
  private async showPreview(itemId: string): Promise<void> {
    this.previewTimer = null;
    this.previewWaits = null;
    let preview;
    try {
      preview = await api.invoke('tab:preview', { itemId });
    } catch {
      return;
    }
    const row = this.rowOf(itemId);
    if (!row || row.classList.contains('active') || !row.matches(':hover')) return;
    this.hidePreview();
    this.previewFor = itemId;
    const host = preview.url ? displayHost(preview.url) : '';
    const card = h(
      'div',
      { class: 'tab-preview' },
      preview.image
        ? h('img', { attrs: { src: preview.image, alt: '' } })
        : h('div', { class: 'no-thumb' }, h('span', {}, host.slice(0, 1).toUpperCase() || '·'), h('span', { class: 'small' }, 'No preview yet')),
      h('div', { class: 'text' }, h('div', { class: 'title' }, preview.title || host), h('div', { class: 'host' }, host)),
    );
    this.el.appendChild(card);
    this.previewEl = card;
    this.placePreview(row);
    enter(card, 0, 4);
  }

  /**
   * The card of a conversation under the pointer (docs/decisions/0010-the-agent-made-visible.md): its title, its mark
   * and where it stands in a few lines (what it does or asks, what it changed, its pull request, what waits its turn).
   * The detail its row leaves out, read when it is wanted; no picture.
   */
  private showAgentCard(itemId: string): void {
    this.previewTimer = null;
    this.previewWaits = null;
    const state = this.store.state;
    const item = state.snapshot?.items[itemId];
    const task = item ? taskOfItem(state.tasks, item) : undefined;
    const row = this.rowOf(itemId);
    if (!item || !task || !row || row.classList.contains('active') || !row.matches(':hover')) return;
    this.hidePreview();
    this.previewFor = itemId;
    const thread = state.threads.find((one) => one.id === task.threadId) ?? null;
    const { status } = taskStateIn(state, task);
    const lines = agentCardLines(status, thread, { changes: state.taskChanges[task.id], pull: task.pull });
    const card = h(
      'div',
      { class: 'tab-preview agent-card' },
      h('div', { class: 'text' }, h('div', { class: 'title' }, this.bead(task, state), h('span', {}, item.title)), ...lines.map((line) => h('div', { class: 'host' }, line))),
    );
    this.el.appendChild(card);
    this.previewEl = card;
    this.placePreview(row);
    enter(card, 0, 4);
  }

  /** Under its row, or above it where there is no room below. */
  private placePreview(row: HTMLElement): void {
    const card = this.previewEl;
    if (!card) return;
    const sidebar = this.el.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    const height = card.offsetHeight;
    let top = rect.bottom - sidebar.top + 4;
    if (top + height > sidebar.height - 8) top = Math.max(8, rect.top - sidebar.top - height - 4);
    card.style.top = `${top}px`;
  }

  /**
   * After the rows were drawn again: the preview stays with its row while the pointer rests on
   * it. It goes when the row is gone or came to the front, and, a frame later (when the page
   * knows what the pointer is on now), when the rows moved away under the pointer.
   */
  private keepPreview(): void {
    const itemId = this.previewFor;
    if (!itemId) return;
    const row = this.rowOf(itemId);
    if (!row || row.classList.contains('active')) {
      this.hidePreview();
      return;
    }
    this.placePreview(row);
    requestAnimationFrame(() => {
      if (this.previewFor !== itemId) return;
      const now = this.rowOf(itemId);
      if (!now || !now.matches(':hover')) this.hidePreview();
    });
  }

  private hidePreview(): void {
    this.previewEl?.remove();
    this.previewEl = null;
    this.previewFor = null;
  }

  private clearDropMarkers(): void {
    for (const el of this.el.querySelectorAll('.item.drop-before, .item.drop-after, .item.drop-swap, .item.drop-into, .group.drop-before, .group.drop-after, .panes-row.drop-before, .panes-row.drop-after, .panes-row.drop, .pane-cell.drop-swap, .pane-cell.drop-into')) el.classList.remove('drop-before', 'drop-after', 'drop-swap', 'drop-into', 'drop');
  }

  // ----- spaces: the strip -----------------------------------------

  /** What the Inbox holds changed: the spaces' marks are drawn again (the left sidebar's). */
  waitsChanged(): void {
    if (this.side !== 'right' && !this.editingSpace) this.renderSpaces(this.store.state);
  }

  private renderSpaces(state: UiState): void {
    const snap = state.snapshot;
    const strip = this.spacesEl;
    // A rename in progress keeps its fields through a redraw: drawn again, they would lose what was typed.
    let keep = this.editingSpace ? strip.querySelector<HTMLElement>(`.space.editing[data-id="${CSS.escape(this.editingSpace)}"]`) : null;
    if (keep && !snap?.spaces.some((space) => space.id === this.editingSpace)) {
      keep = null;
      this.editingSpace = null;
    }
    // So does the disc that has the keyboard.
    const focused = keep === null && strip.contains(document.activeElement) ? ((document.activeElement as HTMLElement).closest<HTMLElement>('.space')?.dataset['id'] ?? null) : null;
    for (const el of [...strip.children]) if (el !== keep) el.remove();
    if (!snap) return;
    let passed = false;
    for (const space of snap.spaces) {
      if (keep && space.id === this.editingSpace) {
        passed = true;
        this.editorSync?.(space);
        continue;
      }
      const disc = this.spaceDisc(space, space.id === snap.activeSpaceId, snap.spaces, this.spaceNote(space, state));
      if (keep && !passed) strip.insertBefore(disc, keep);
      else strip.appendChild(disc);
    }
    if (focused) strip.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    // The disc something was dropped on says that it took it (colour only, for a moment).
    const landed = this.landed;
    const since = landed ? performance.now() - landed.at : LANDED_MS;
    if (landed && since < LANDED_MS) {
      const glyph = strip.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(landed.spaceId)}"] .space-glyph`);
      if (glyph) glyph.animate([{ boxShadow: '0 0 0 3px var(--accent-ring)' }, { boxShadow: '0 0 0 3px transparent' }], { duration: LANDED_MS, easing: 'ease-out' }).currentTime = since;
    } else this.landed = null;
    // The open space's pill stays in sight when there are more discs than fit.
    const key = `${snap.activeSpaceId} ${snap.spaces.length}`;
    this.settleStrip(key !== this.stripKey);
    this.stripKey = key;
    if (this.colourPop && !snap.spaces.some((space) => space.id === this.colourPop?.dataset['space'])) this.hideSpaceColour();
    if (this.iconFrom && !snap.spaces.some((space) => space.id === this.iconFrom?.spaceId)) this.hideSpaceIcon(false);
  }

  /** Brings the open space's pill into sight (with a neighbour on either side) and shows on which sides the strip goes on. */
  private settleStrip(reveal: boolean): void {
    const strip = this.spacesEl;
    const pill = strip.querySelector<HTMLElement>('.space.active');
    if (reveal && pill && strip.scrollWidth > strip.clientWidth + 1) {
      const left = pill.offsetLeft - 34;
      const right = pill.offsetLeft + pill.offsetWidth + 34;
      if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left);
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
    }
    strip.classList.toggle('more-left', strip.scrollLeft > 1);
    strip.classList.toggle('more-right', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1);
  }

  /**
   * The most urgent state of what is in a space: something waits for the user (what the Inbox holds of its
   * conversations, and of Orca's bots whose chat stands in it; a terminal marked for attention; or a page with a
   * question that is not on screen), else some sessions are at work.
   */
  private spaceNote(space: Space, state: UiState): { waiting: number; working: number; asking: number } {
    let waiting = 0;
    let working = 0;
    let asking = 0;
    // The Inbox's own list (shared/inbox-count.ts `waitList`), so that the marks and the Inbox count the same things.
    const held = this.actions.waitingConversations?.() ?? new Set<string>();
    const bots = waitList([], new Set(), state.orcaBots, Date.now()).bots;
    const owners = bots.length > 0 ? botChatOwners(state.orcaBots) : new Map<string, string>();
    const botsHere = new Set<string>();
    for (const itemId of space.itemIds) {
      const item = state.snapshot?.items[itemId];
      if (item?.kind === 'web' && state.asking.includes(item.id)) asking += 1;
      if (item?.kind === 'agent') {
        // A conversation: it asks or has answered, or it works.
        const thread = state.threads.find((t) => t.id === item.threadId);
        // One that was put to sleep does not count among what waits or works until it wakes.
        if (thread && thread.snooze !== null && thread.snooze > Date.now()) continue;
        const owner = owners.get(item.threadId);
        if (owner !== undefined) botsHere.add(owner);
        if (held.has(item.threadId)) waiting += 1;
        else if (thread && (thread.status === 'working' || thread.status === 'starting')) working += 1;
      }
      if (item?.kind !== 'terminal') continue;
      const session = state.sessions.find((s) => s.id === item.sessionId);
      if (!session || session.status === 'exited') continue;
      // A terminal is in no Inbox: one that finished or waits out of sight is marked here as it always was.
      if (state.attention.includes(session.id)) waiting += 1;
      else if (session.agent ? session.agent.phase === 'thinking' || session.agent.phase === 'tool' : session.status === 'running') working += 1;
    }
    // A bot that waits counts once in each space where one of its chats stands, by what it waits on.
    for (const { bot, now } of bots) if (botsHere.has(bot.id)) waiting += now.waits;
    return { waiting: waiting + asking, working, asking };
  }

  /** A space change the pointer asked for (a disc, a swipe, a drop on a disc): the sidebar may slide to it. */
  private goToSpace(spaceId: string): void {
    this.slideAsked = performance.now();
    void api.invoke('space:activate', { spaceId }).catch(this.actions.report);
  }

  /** What is being dragged can be made a bookmark: a tab, a split, a folder, a favorite. */
  private carriesPage(): boolean {
    return Boolean(this.dragging || this.draggingSplit || this.draggingGroup || this.draggingFavorite);
  }

  /** What is being dragged can be given to another space: a tab, a split, a folder, a favorite, a bookmark or a folder of them. */
  private carries(): boolean {
    return Boolean(this.dragging || this.draggingSplit || this.draggingGroup || this.draggingFavorite || this.draggingBookmark || this.draggingFolder !== null);
  }

  /** What is being dragged goes to `spaceId`. Tabs take the view along (the sidebar slides after them); what is kept leaves and the view stays. */
  private dropOnSpace(spaceId: string): void {
    const { dragging: itemId, draggingSplit: splitId, draggingGroup: groupId, draggingFavorite: favoriteId, draggingBookmark: bookmarkId, draggingFolder: folder } = this;
    this.cancelDrag();
    this.actions.dragItem(null);
    if (itemId || splitId || groupId) this.slideAsked = performance.now();
    else this.landed = { spaceId, at: performance.now() };
    if (itemId) this.actions.moveItemToSpace(itemId, spaceId);
    else if (splitId) void api.invoke('split:move-space', { splitId, spaceId }).catch(this.actions.report);
    else if (groupId) void api.invoke('group:move-space', { groupId, spaceId }).catch(this.actions.report);
    else if (favoriteId) void api.invoke('favorite:space', { id: favoriteId, spaceId }).catch(this.actions.report);
    else if (bookmarkId) void api.invoke('bookmark:space', { id: bookmarkId, spaceId }).catch(this.actions.report);
    else if (folder !== null) void api.invoke('bookmark:folder-space', { folder, spaceId }).catch(this.actions.report);
  }

  /** One space in the strip: a disc, or, for the open one, the pill with its name. */
  private spaceDisc(space: Space, active: boolean, spaces: Space[], note: { waiting: number; working: number; asking: number }): HTMLElement {
    if (this.editingSpace === space.id) return this.spaceEditor(space, active);
    const mark = spaceMark(space, active ? 12 : 13);
    // The open space's disc is its colour: a click on it opens the palette (a closed one's disc opens the space).
    const glyph = active
      ? h(
          'button',
          {
            class: 'space-glyph',
            title: `Colour of ${space.name}…`,
            attrs: { tabindex: '-1', 'aria-label': `Colour of ${space.name}…` },
            on: {
              click: (event) => {
                event.stopPropagation();
                // The second click of a double-click on a disc that just became this pill is not a wish for the palette.
                if (event.detail > 1) return;
                if (this.colourPop?.dataset['space'] === space.id) this.hideSpaceColour();
                else this.showSpaceColour(space.id);
              },
              dblclick: (event) => event.stopPropagation(),
            },
          },
          mark,
        )
      : h('span', { class: 'space-glyph' }, mark);
    // A space with a colour of its own wears it; the mark on it is white or ink, whichever stands out.
    const colour = hexColour(space.colour);
    if (colour) {
      glyph.style.setProperty('--space-colour', colour);
      glyph.style.setProperty('--space-ink', luminance(parseColour(colour)) > 0.3 ? '#1c2230' : '#ffffff');
    }
    // What its sessions do is said with the marks the rows use, on the disc: the amber one for a
    // session that waits, the pulse for one at work. The words are in the tooltip and in the
    // disc's accessible name.
    const sessions = note.waiting - note.asking;
    const waits = [
      sessions > 0 ? `${sessions} ${sessions === 1 ? 'session waits' : 'sessions wait'} for you` : '',
      note.asking > 0 ? `${note.asking} ${note.asking === 1 ? 'tab asks' : 'tabs ask'} you something` : '',
    ].filter(Boolean);
    const noteTitle = waits.length > 0 ? waits.join(', ') : note.working > 0 ? `${note.working} ${note.working === 1 ? 'session is' : 'sessions are'} running` : '';
    const holds = `${space.itemIds.length} ${space.itemIds.length === 1 ? 'tab' : 'tabs'}`;
    // Another window shows it: a press brings that window forward. Its disc wears a ring.
    const elsewhere = !active && (this.store.state.snapshot?.elsewhere?.includes(space.id) ?? false);
    const says = [space.name, space.private ? 'private: nothing is saved' : '', elsewhere ? 'open in another window' : '', noteTitle, active ? (space.projectRoot ?? '') : holds, active ? 'double-click to rename' : ''].filter(Boolean).join(' · ');
    const el: HTMLElement = h(
      'div',
      {
        class: `space${active ? ' active' : ''}${space.private ? ' private' : ''}${elsewhere ? ' in-window' : ''}${note.waiting > 0 ? ' st-waiting' : note.working > 0 ? ' st-running' : ''}`,
        dataset: { id: space.id },
        title: says,
        attrs: { draggable: 'true', role: 'button', tabindex: '0', 'aria-label': `Space ${space.name}${space.private ? ', private' : ''}${elsewhere ? ', open in another window' : ''}${noteTitle ? `, ${noteTitle}` : ''}`, ...(active ? { 'aria-current': 'true' } : {}) },
        on: {
          dragstart: (event) => {
            this.draggingSpace = space.id;
            event.dataTransfer?.setData('text/plain', space.name);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            el.classList.add('dragging');
          },
          dragend: () => {
            this.draggingSpace = null;
            el.classList.remove('dragging');
            for (const other of this.spacesEl.querySelectorAll('.space')) other.classList.remove('drop-target', 'drop-before', 'drop-after');
          },
          dragover: (event) => {
            if (this.draggingSpace) {
              if (this.draggingSpace === space.id) return;
              event.preventDefault();
              const rect = el.getBoundingClientRect();
              const after = event.clientX > rect.left + rect.width / 2;
              el.classList.toggle('drop-before', !after);
              el.classList.toggle('drop-after', after);
            } else if (!active && this.carries()) {
              event.preventDefault();
              el.classList.add('drop-target');
            }
          },
          dragleave: () => el.classList.remove('drop-target', 'drop-before', 'drop-after'),
          drop: (event) => {
            el.classList.remove('drop-target', 'drop-before', 'drop-after');
            if (this.draggingSpace) {
              if (this.draggingSpace === space.id) return;
              event.preventDefault();
              event.stopPropagation();
              const all = this.store.state.snapshot?.spaces ?? [];
              const rect = el.getBoundingClientRect();
              const after = event.clientX > rect.left + rect.width / 2;
              const from = all.findIndex((s) => s.id === this.draggingSpace);
              let to = all.findIndex((s) => s.id === space.id) + (after ? 1 : 0);
              if (from !== -1 && from < to) to -= 1;
              void api.invoke('space:move', { spaceId: this.draggingSpace, toIndex: to }).catch(this.actions.report);
            } else if (!active && this.carries()) {
              event.preventDefault();
              event.stopPropagation();
              this.dropOnSpace(space.id);
            }
          },
          click: () => {
            if (!active) this.goToSpace(space.id);
          },
          keydown: (event) => {
            if (event.target !== el) return;
            // ← → walk the strip.
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              const discs = [...this.spacesEl.querySelectorAll<HTMLElement>(':scope > .space')];
              const next = discs[discs.indexOf(el) + (event.key === 'ArrowRight' ? 1 : -1)];
              if (next) {
                event.preventDefault();
                next.focus();
              }
              return;
            }
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            // By key: in place at once, as everything a key does.
            if (!active) void api.invoke('space:activate', { spaceId: space.id }).catch(this.actions.report);
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('space:context-menu', { spaceId: space.id, x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
          dblclick: () => {
            this.editingSpace = space.id;
            this.render(this.store.state);
          },
        },
      },
      h('span', { class: 'disc' }, glyph, noteTitle ? h('span', { class: `dot ${note.waiting > 0 ? 'attention' : 'running'}`, title: noteTitle }) : null),
      // The pill is as wide as the longest name asks for, whichever space is open: the discs
      // after it keep their places from one space to the next.
      active
        ? h(
            'span',
            { class: 'label' },
            h('span', { class: 'name' }, space.name),
            ...spaces.filter((other) => other.id !== space.id).map((other) => h('span', { class: 'fit', attrs: { 'aria-hidden': 'true' } }, other.name)),
          )
        : null,
      active && space.accent && space.accent !== 'mono' ? h('span', { class: 'space-accent', dataset: { accent: space.accent } }) : null,
    );
    return el;
  }

  /**
   * The name and the icon of a space, as two fields in its place in the strip. The icon field shows
   * a ready-made icon the space wears (Backspace takes it off); a press on it opens the icons beside
   * it, and what is typed into it is the space's own glyph.
   */
  private spaceEditor(space: Space, active: boolean): HTMLElement {
    const glyphInput = h('input', { class: 'glyph', value: space.glyph ?? '', placeholder: '☺', title: 'Icon: an emoji or up to two characters, or press for the icons', spellcheck: false, attrs: { 'aria-label': 'Icon', autocomplete: 'off', name: 'space-icon' } });
    const input = h('input', { class: 'name', value: space.name, spellcheck: false, attrs: { 'aria-label': 'Name of the space', autocomplete: 'off', name: 'space-name' } });
    const worn = h('span', { class: 'space-mark-worn', attrs: { 'aria-hidden': 'true' } });
    const field = h('span', { class: 'space-mark-field' }, worn, glyphInput);
    // The icon the field shows (null: none), and the mark as main last said it: a change there (the icons) is shown here.
    let iconId: SpaceIconId | null = space.icon;
    let said = `${space.icon} ${space.glyph}`;
    const showIcon = (): void => {
      const on = iconId !== null && glyphInput.value === '';
      worn.replaceChildren(...(on && iconId ? [spaceIconSvg(iconId, 14)] : []));
      glyphInput.placeholder = on ? '' : '☺';
      // A screen reader hears the icon the field shows, as it hears the characters typed into it.
      glyphInput.setAttribute('aria-label', on && iconId ? `Icon: ${spaceIcon(iconId)?.name ?? ''}` : 'Icon');
    };
    showIcon();
    this.editorSync = (now) => {
      if (now.id !== space.id || `${now.icon} ${now.glyph}` === said) return;
      said = `${now.icon} ${now.glyph}`;
      iconId = now.icon;
      glyphInput.value = now.glyph ?? '';
      showIcon();
    };
    let done = false;
    const finish = (commit: boolean) => {
      if (done || this.editingSpace !== space.id) return;
      done = true;
      this.editingSpace = null;
      this.editorSync = null;
      if (this.iconFrom?.field === glyphInput) this.hideSpaceIcon(false);
      const now = this.store.state.snapshot?.spaces.find((s) => s.id === space.id) ?? space;
      const name = input.value.trim() || now.name;
      const typed = ownGlyph(glyphInput.value);
      const mark: SpaceMark = typed ? { glyph: typed } : iconId ? { icon: iconId } : null;
      const markChanged = (mark && 'icon' in mark ? mark.icon : null) !== now.icon || (mark && 'glyph' in mark ? mark.glyph : null) !== now.glyph;
      const nameChanged = name !== now.name;
      if (commit && nameChanged) void api.invoke('space:rename', { spaceId: space.id, name }).catch(this.actions.report);
      if (commit && markChanged) void api.invoke('space:icon', { spaceId: space.id, icon: mark && 'icon' in mark ? mark.icon : null, glyph: mark && 'glyph' in mark ? mark.glyph : null }).catch(this.actions.report);
      if (!commit || (!nameChanged && !markChanged)) this.render(this.store.state);
    };
    for (const one of [glyphInput, input]) {
      one.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Enter') finish(true);
        if (event.key === 'Escape') {
          // The icons beside the field close first; the rename is cancelled by the next Escape.
          if (this.iconFrom?.field === glyphInput) {
            event.stopPropagation();
            this.hideSpaceIcon(true);
          } else finish(false);
        }
      });
      one.addEventListener('blur', () => {
        // Moving between the two fields, or into the icons beside them, is not "done".
        requestAnimationFrame(() => {
          const now = document.activeElement;
          if (now !== glyphInput && now !== input && !(now instanceof Node && this.iconPop?.contains(now))) finish(true);
        });
      });
    }
    glyphInput.addEventListener('keydown', (event) => {
      // An icon in the field is taken off as a character would be.
      if ((event.key === 'Backspace' || event.key === 'Delete') && glyphInput.value === '' && iconId !== null) {
        event.preventDefault();
        iconId = null;
        showIcon();
      }
      // From the field into the icons beside it.
      if (event.key === 'ArrowDown' && this.iconFrom?.field === glyphInput) {
        event.preventDefault();
        this.iconFocus?.();
      }
    });
    // Typing is choosing one's own: the icons step aside, and the icon in the field gives way to what is typed.
    glyphInput.addEventListener('input', () => {
      if (this.iconFrom?.field === glyphInput) this.hideSpaceIcon(false);
      showIcon();
    });
    // A press on the field (not the keyboard arriving in it) opens the icons; another press closes them.
    glyphInput.addEventListener('click', () => {
      if (this.iconFrom?.field === glyphInput) this.hideSpaceIcon(false);
      else this.showSpaceIcon(space.id, glyphInput);
    });
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    return h('div', { class: `space editing${active ? ' active' : ''}`, dataset: { id: space.id } }, field, input);
  }

  // ----- a space's icon -----------------------------------------------------------

  /** Gives the keyboard to the icon in use (or the first) while the icons are open. */
  private iconFocus: (() => void) | null = null;

  /**
   * The icons for one space, next to its row (from its menu: Icon…, or a press on the rename's icon
   * field). From the menu the keyboard goes into the icons and comes back where it was when they
   * close; from the field it stays in the field, which is the field for one's own then.
   */
  showSpaceIcon(spaceId: string, field: HTMLInputElement | null = null): void {
    const back = field ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    this.hideSpaceIcon(false);
    this.hideSpaceColour();
    const space = this.store.state.snapshot?.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    // The sidebar stays out while the icons are open, also when it was folded or only peeking.
    this.actions.hold('icon');
    const picker = iconPicker({
      space,
      own: field === null,
      onPick: (mark, done) => {
        void api.invoke('space:icon', { spaceId, icon: mark && 'icon' in mark ? mark.icon : null, glyph: mark && 'glyph' in mark ? mark.glyph : null }).catch(this.actions.report);
        if (done) this.hideSpaceIcon(true);
      },
    });
    const pop = h('div', { class: 'sip', dataset: { space: spaceId }, attrs: { role: 'dialog', 'aria-label': `Icon of ${space.name}` } }, picker.el);
    pop.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.stopPropagation();
      this.hideSpaceIcon(true);
    });
    // The keyboard leaving the icons for anywhere but the field they came from closes them.
    pop.addEventListener('focusout', (event) => {
      const to = event.relatedTarget;
      if (this.iconPop !== pop || !(to instanceof Node) || pop.contains(to) || to === field) return;
      this.hideSpaceIcon(false);
    });
    // From the field, a press on a tile leaves the keyboard in the field.
    if (field) pop.addEventListener('mousedown', (event) => event.preventDefault());
    this.iconPop = pop;
    this.iconFrom = { spaceId, field, back };
    this.iconFocus = picker.focusChoice;
    this.el.appendChild(pop);
    // Under the space's row when there is room, else above it.
    this.whenLaidOut(() => {
      const row = this.spacesEl.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(spaceId)}"]`);
      const side = this.el.getBoundingClientRect();
      const anchor = row?.getBoundingClientRect() ?? side;
      const height = pop.offsetHeight;
      const below = anchor.bottom + 6 + height <= side.bottom - 8;
      pop.style.top = `${Math.max(8, below ? anchor.bottom + 6 - side.top : anchor.top - 6 - height - side.top)}px`;
      if (!field && pop.isConnected) picker.focusChoice();
    });
    window.setTimeout(() => document.addEventListener('pointerdown', this.onIconOutside, true), 0);
  }

  /** `refocus`: the keyboard goes back to where it was before the icons opened (a choice, Escape). */
  hideSpaceIcon(refocus: boolean): void {
    const pop = this.iconPop;
    const from = this.iconFrom;
    if (!pop || !from) return;
    this.iconPop = null;
    this.iconFrom = null;
    this.iconFocus = null;
    document.removeEventListener('pointerdown', this.onIconOutside, true);
    pop.remove();
    this.actions.release('icon');
    if (!refocus) return;
    // A disc of the strip is drawn anew at every change: the keyboard goes to the one drawn now.
    const disc = from.back?.closest<HTMLElement>('.space[data-id]')?.dataset['id'];
    const target = from.back?.isConnected ? from.back : disc ? this.spacesEl.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(disc)}"]`) : null;
    target?.focus({ preventScroll: true });
  }

  private onIconOutside = (event: PointerEvent): void => {
    const target = event.target as Node;
    // The field that opened them closes them with its own press.
    if (this.iconFrom?.field?.contains(target)) return;
    if (this.iconPop && !this.iconPop.contains(target)) this.hideSpaceIcon(false);
  };

  // ----- a project's icon -------------------------------------------------------------

  /**
   * `showProjectIcon`: a project's icons, under its folder's head (above it when there is no room), from its menu:
   * Change Icon…. The sidebar stays out while they are open; the keyboard goes into them and back where it was.
   */
  /** The tray whose card of what it keeps is open, by its folder's id; null: none. */
  private trayKeepOpen: string | null = null;
  private trayKeepCard: { pop: HTMLElement; close: (refocus: boolean) => void } | null = null;

  /**
   * What a project's tray keeps: a card under the tray's head with two choices, the days and the pages; a press keeps
   * it for the project at once (every space's tray of it), and what it no longer keeps goes to History › Archived.
   * Escape, a press elsewhere or the ⚙ again closes it; the keyboard goes back to the ⚙.
   */
  showTrayKeep(groupId: string, root: string, name: string): void {
    this.hideTrayKeep(false);
    const head = (): HTMLElement | null => this.listEl.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(groupId)}"] > .tab-group-head`);
    const back = (): HTMLElement | null => head()?.querySelector<HTMLElement>('.tray-keep') ?? null;
    head()?.scrollIntoView({ block: 'nearest' });
    const kept = trayKeepOf(this.trayKeeps, root);
    let days = kept?.days ?? null;
    let items = kept?.items ?? null;
    const choices = (label: string, options: ReadonlyArray<number | null>, now: () => number | null, unit: (n: number) => string, choose: (value: number | null) => void): HTMLElement => {
      const group = h('div', { class: 'segmented tkeep-seg', attrs: { role: 'group', 'aria-label': label } });
      const draw = (): void => {
        for (const button of group.querySelectorAll<HTMLButtonElement>('.seg')) {
          const on = button.dataset['value'] === String(now());
          button.classList.toggle('on', on);
          button.setAttribute('aria-pressed', String(on));
        }
      };
      for (const value of options) {
        group.append(
          h(
            'button',
            {
              class: 'seg',
              type: 'button',
              title: value === null ? `Keep every ${label === 'Days' ? 'day' : 'page'}` : unit(value),
              dataset: { value: String(value) },
              on: {
                click: () => {
                  if (now() === value) return;
                  choose(value);
                  draw();
                },
              },
            },
            value === null ? 'All' : String(value),
          ),
        );
      }
      draw();
      return group;
    };
    const keep = (): void => void api.invoke('tray:keep', { root, days, items }).catch(this.actions.report);
    const pop = h(
      'div',
      { class: 'sip tkeep', dataset: { group: groupId }, attrs: { role: 'dialog', 'aria-label': `What ${name}’s tray keeps` } },
      h('div', { class: 'tkeep-title' }, `What “${name}” keeps`),
      h(
        'div',
        { class: 'tkeep-row' },
        h('span', { class: 'tkeep-label' }, 'Days'),
        choices('Days', [null, 1, 2, 3, 7, 30], () => days, (n) => (n === 1 ? 'Pages of today' : `Pages of the last ${n} days`), (value) => {
          days = value;
          keep();
        }),
      ),
      h(
        'div',
        { class: 'tkeep-row' },
        h('span', { class: 'tkeep-label' }, 'Pages'),
        choices('Pages', [null, 3, 5, 10, 20, 50], () => items, (n) => `The newest ${n} pages`, (value) => {
          items = value;
          keep();
        }),
      ),
      h('p', { class: 'tkeep-note' }, 'Older pages go to History › Archived. Nothing is deleted; boards stay.'),
    );
    const outside = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (back()?.contains(target)) return;
      if (!pop.contains(target)) close(false);
    };
    const close = (refocus: boolean): void => {
      if (this.trayKeepCard?.pop !== pop) return;
      this.trayKeepCard = null;
      this.trayKeepOpen = null;
      document.removeEventListener('pointerdown', outside, true);
      pop.remove();
      this.actions.release('tray-keep');
      back()?.classList.remove('on');
      back()?.setAttribute('aria-expanded', 'false');
      if (refocus) back()?.focus({ preventScroll: true });
    };
    pop.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    pop.addEventListener('focusout', (event) => {
      const to = event.relatedTarget;
      if (to instanceof Node && !pop.contains(to) && !back()?.contains(to)) close(false);
    });
    this.actions.hold('tray-keep');
    this.trayKeepOpen = groupId;
    this.trayKeepCard = { pop, close };
    this.el.appendChild(pop);
    back()?.classList.add('on');
    back()?.setAttribute('aria-expanded', 'true');
    // Under the tray's head when there is room, else above it.
    const host = this.el.getBoundingClientRect();
    const anchor = head()?.getBoundingClientRect() ?? host;
    const height = pop.offsetHeight;
    const below = anchor.bottom + 6 + height <= host.bottom - 8;
    pop.style.top = `${Math.max(8, below ? anchor.bottom + 6 - host.top : anchor.top - 6 - height - host.top)}px`;
    pop.querySelector<HTMLElement>('.seg.on')?.focus({ preventScroll: true });
    window.setTimeout(() => {
      if (this.trayKeepCard?.pop === pop) document.addEventListener('pointerdown', outside, true);
    }, 0);
  }

  /** Closes the card of what a tray keeps, if it is open (`refocus`: the keyboard goes back to its ⚙). */
  hideTrayKeep(refocus: boolean): void {
    this.trayKeepCard?.close(refocus);
  }

  showProjectIcon(groupId: string): void {
    this.hideSpaceIcon(false);
    this.hideSpaceColour();
    const back = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const head = (): HTMLElement | null => this.listEl.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(groupId)}"] > .tab-group-head`);
    head()?.scrollIntoView({ block: 'nearest' });
    this.actions.hold('project-icon');
    const opened = openProjectIcon({
      groupId,
      store: this.store,
      host: this.el,
      fit: 'across',
      anchor: head,
      back: () => (back?.isConnected ? back : null),
      closed: () => this.actions.release('project-icon'),
      report: this.actions.report,
    });
    if (!opened) this.actions.release('project-icon');
  }

  /** A folder's colour, from its menu: the Colour row under its head. */
  showFolderColour(groupId: string): void {
    this.hideSpaceIcon(false);
    this.hideSpaceColour();
    const back = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const head = (): HTMLElement | null => this.listEl.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(groupId)}"] > .tab-group-head`);
    head()?.scrollIntoView({ block: 'nearest' });
    this.actions.hold('icon');
    const opened = openFolderColour({
      groupId,
      store: this.store,
      host: this.el,
      anchor: head,
      back: () => (back?.isConnected ? back : null),
      closed: () => this.actions.release('icon'),
      report: this.actions.report,
    });
    if (!opened) this.actions.release('icon');
  }

  // ----- a space's own colour ---------------------------------------------------------

  /**
   * Runs `place` once the sidebar is laid out: at once where it is, else on the first frame it is. A folded sidebar
   * asked out for a palette (a space's colour, its icons) comes out a few frames later (its glide waits for the pages'
   * pictures): measured before that, the palette would stand at the sidebar's top, over the spaces.
   */
  private whenLaidOut(place: () => void, tries = 90): void {
    if (this.el.getClientRects().length > 0 && this.el.getBoundingClientRect().width > 0) return place();
    if (tries > 0) requestAnimationFrame(() => this.whenLaidOut(place, tries - 1));
  }

  /** The palette for one space, next to its row (from its menu: Colour…). */
  showSpaceColour(spaceId: string): void {
    this.hideSpaceColour();
    this.hideSpaceIcon(false);
    const space = this.store.state.snapshot?.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    // The sidebar stays out while the palette is open, also when it was folded or only peeking:
    // the system's colour picker is a window of its own, and the pointer leaves for it.
    this.actions.hold('colour');
    const close = h('button', { class: 'iconbtn sm', title: 'Close', on: { click: () => this.hideSpaceColour() } }, icon('x', 12));
    const pop = h(
      'div',
      { class: 'space-colour', dataset: { space: spaceId }, attrs: { role: 'dialog', 'aria-label': `Colour of ${space.name}` } },
      h('div', { class: 'head' }, h('b', {}, `Colour of ${space.name}`), close),
    );
    const draw = (value: string | null): void => {
      pop.querySelector('.colour-palette')?.remove();
      pop.appendChild(
        colourPalette({
          value,
          noneLabel: 'Default (Midnight and Sunny)',
          noneSeed: null,
          onPick: (colour) => {
            const hadFocus = paletteHasFocus();
            void api.invoke('space:colour', { spaceId, colour }).catch(this.actions.report);
            draw(colour);
            refocusPalette(pop, hadFocus);
          },
        }),
      );
    };
    draw(space.colour);
    pop.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      this.hideSpaceColour();
    });
    this.colourPop = pop;
    this.el.appendChild(pop);
    // Under the space's row when there is room, else above it.
    this.whenLaidOut(() => {
      const row = this.spacesEl.querySelector<HTMLElement>(`.space[data-id="${spaceId}"]`);
      const side = this.el.getBoundingClientRect();
      const anchor = row?.getBoundingClientRect() ?? side;
      const height = pop.getBoundingClientRect().height;
      const below = anchor.bottom + 6 + height <= side.bottom - 8;
      pop.style.top = `${Math.max(8, below ? anchor.bottom + 6 - side.top : anchor.top - 6 - height - side.top)}px`;
      // (Focused once it can be: an element of a sidebar not laid out yet takes no focus, and Escape would go nowhere.)
      if (pop.isConnected) close.focus();
    });
    window.setTimeout(() => document.addEventListener('pointerdown', this.onColourOutside, true), 0);
  }

  hideSpaceColour(): void {
    if (!this.colourPop) return;
    document.removeEventListener('pointerdown', this.onColourOutside, true);
    this.colourPop.remove();
    this.colourPop = null;
    this.actions.release('colour');
  }

  private onColourOutside = (event: PointerEvent): void => {
    const target = event.target as HTMLElement;
    // The disc that opened it closes it with its own click.
    if (target.closest?.(`.space[data-id="${this.colourPop?.dataset['space'] ?? ''}"] button.space-glyph`)) return;
    if (this.colourPop && !this.colourPop.contains(target)) this.hideSpaceColour();
  };

  // ----- dock extras ----------------------------------------------------------------

  private toggleDownloads(): void {
    // Pressed, the list is the user's: it stays until they close it.
    this.store.update((s) => ({ downloadsOpen: !s.downloadsOpen, downloadsAuto: false }));
  }

  // ----- the agents' names, for the kept rows ------------------------------------------------------------------------

  /** The presets, from main, for the kept rows' agent names; asked for again after half a minute. */
  private async loadPresets(): Promise<void> {
    if (performance.now() - this.presetsAt < 30_000 && this.presets.length > 0) return;
    this.presetsAt = performance.now();
    try {
      this.setPresets(await api.invoke('agent:presets'));
    } catch {
      /* main is not there yet: the names come with the next look */
    }
  }

  /** `setPresets`: the presets as Settings has them now (app.ts hands them over at boot and whenever they change). */
  /** What each project's trays keep: the card at a tray's ⚙ starts from it. */
  private trayKeeps: TrayKeep[] = [];
  setTrayKeep(kept: TrayKeep[]): void {
    this.trayKeeps = kept;
  }

  setPresets(presets: AgentPreset[]): void {
    const facts = (list: AgentPreset[]): string => JSON.stringify(list.map((preset) => [preset.id, preset.name, preset.use ?? '', preset.kind, preset.command]));
    const changed = facts(presets) !== facts(this.presets);
    this.presets = presets;
    this.presetsAt = performance.now();
    if (!changed) return;
    // The kept rows name their agents: drawn again with the names that are.
    if (this.store.state.drafts.length > 0) this.render(this.store.state);
  }

  private presetName(presetId: string): string {
    return this.presets.find((preset) => preset.id === presetId)?.name ?? 'its agent';
  }

  // ----- what waits for the user: the bell and the list of what was told under it --------

  /**
   * The bell, with the count of what is unread: it opens what was told under it, and stays (without a count) while
   * the inbox holds anything read, so that what was told can be read again or cleared.
   */
  private drawWaits(state: UiState): void {
    const unread = state.inbox.filter((entry) => !entry.read).length;
    const told = state.inbox.length;
    const focusWasHere = document.activeElement === this.waitsToldBtn || this.toldEl.contains(document.activeElement);
    this.drawTold(state);
    // The inbox emptied (Clear): the list under the bell closes with it, at once.
    if (told === 0 && this.toldOpen) this.setToldOpen(false, true);
    const sig = JSON.stringify([unread, told > 0]);
    if (sig === this.waitsSig) return;
    this.waitsSig = sig;
    this.waitsToldBtn.hidden = told === 0;
    this.waitsToldBtn.replaceChildren(h('span', { class: 'wait-item told' }, icon('bell', 12), unread > 0 ? h('span', { class: 'count' }, String(unread)) : null), icon('chevron', 10));
    const name = unread > 0 ? `Notifications: ${unread} unread` : 'Notifications';
    this.waitsToldBtn.title = name;
    this.waitsToldBtn.setAttribute('aria-label', name);
    // The part the keyboard was on went away (the inbox was cleared from its own list): it stays near, or goes to the row.
    if (focusWasHere && (document.activeElement === document.body || document.activeElement === null)) {
      const next = !this.waitsToldBtn.hidden ? this.waitsToldBtn : this.dashBtn;
      next.focus({ preventScroll: true });
    }
  }

  /**
   * What was told under the bell, open or closed. A press lets it unfold and fold again (the app's motion for a list,
   * 200 ms; interrupted, it turns from where it is); a key, or a change nobody asked for, shows the end at once.
   */
  setToldOpen(open: boolean, instant = keyboardDriven()): void {
    if (this.toldOpen === open) return;
    this.toldOpen = open;
    const leaving = !open && this.toldEl.contains(document.activeElement);
    if (instant) this.homeWrap.classList.add('instant');
    this.toldEl.classList.toggle('open', open);
    this.waitsToldBtn.setAttribute('aria-expanded', String(open));
    if (instant) {
      void this.homeWrap.offsetHeight;
      this.homeWrap.classList.remove('instant');
    }
    if (leaving && !this.waitsToldBtn.hidden) this.waitsToldBtn.focus({ preventScroll: true });
    // Opened again, it is a new look: Tab stops at the newest.
    if (!open) {
      this.toldAt = null;
      const stop = this.toldStop();
      for (const el of this.toldEntries.values()) el.tabIndex = el === stop ? 0 : -1;
    }
  }

  /**
   * What was told while the user looked elsewhere (main/notify.ts), newest first: what it was (finished, asks, stopped, a
   * terminal's bell) by its sign, whose, its words and when; the unread with a dot and in the strong ink. A press opens
   * where it came from and marks it read. The entries are made once and marked in place: one under the pointer is never
   * drawn anew (a row made again between press and release loses the click).
   */
  private drawTold(state: UiState): void {
    const sig = JSON.stringify(state.inbox.map((entry) => [entry.id, entry.read]));
    if (sig === this.toldSig) return;
    this.toldSig = sig;
    const ids = new Set(state.inbox.map((entry) => entry.id));
    for (const [id, el] of this.toldEntries) {
      if (ids.has(id)) continue;
      el.remove();
      this.toldEntries.delete(id);
    }
    // In the inbox's order. It only ever grows at its head, so a kept entry is never moved, only new ones put in.
    let cursor = this.toldList.firstElementChild;
    for (const entry of state.inbox) {
      let el = this.toldEntries.get(entry.id);
      if (!el) {
        el = this.toldEntry(entry);
        this.toldEntries.set(entry.id, el);
      }
      if (el === cursor) cursor = cursor.nextElementSibling;
      else this.toldList.insertBefore(el, cursor);
      el.classList.toggle('unread', !entry.read);
      this.sayAgo(el);
    }
    if (this.toldAt !== null && !this.toldEntries.has(this.toldAt)) this.toldAt = null;
    const stop = this.toldStop();
    for (const el of this.toldEntries.values()) el.tabIndex = el === stop ? 0 : -1;
    const unread = state.inbox.some((entry) => !entry.read);
    // Mark All Read goes when nothing is unread; the keyboard on it goes to its neighbour.
    if (!unread && document.activeElement === this.toldReadAll) this.toldClear.focus({ preventScroll: true });
    this.toldReadAll.hidden = !unread;
  }

  private toldEntry(entry: InboxEntry): HTMLElement {
    return h(
      'button',
      {
        class: `told-entry ${entry.kind}`,
        type: 'button',
        title: entry.body,
        tabIndex: -1,
        dataset: { told: entry.id, at: String(entry.at) },
        on: { click: () => void api.invoke('inbox:open', { id: entry.id }).catch(this.actions.report) },
      },
      h('span', { class: 'told-sign' }, icon(TOLD_SIGN[entry.kind], 13)),
      h(
        'span',
        { class: 'told-words' },
        h('span', { class: 'told-head' }, h('span', { class: 'told-from' }, entry.title), h('time', { class: 'told-ago', attrs: { datetime: new Date(entry.at).toISOString() } })),
        h('span', { class: 'told-body' }, entry.body),
      ),
    );
  }

  /** How long ago, on the entry and in its name: "5m" to the eye, "5 minutes ago" to a screen reader, "Unread" first. */
  private sayAgo(el: HTMLElement): void {
    const at = Number(el.dataset['at']);
    const time = el.querySelector('.told-ago');
    const short = agoShort(at);
    if (time && time.textContent !== short) time.textContent = short;
    const from = el.querySelector('.told-from')?.textContent ?? '';
    const body = el.querySelector('.told-body')?.textContent ?? '';
    el.setAttribute('aria-label', `${el.classList.contains('unread') ? 'Unread: ' : ''}${from}: ${body}, ${agoWords(at)}`);
  }

  /** The entry Tab stops at in the list: the one the keyboard was last at, else the newest. */
  private toldStop(): HTMLElement | null {
    return (this.toldAt !== null ? this.toldEntries.get(this.toldAt) : undefined) ?? (this.toldList.firstElementChild as HTMLElement | null);
  }

  private focusTold(el: HTMLElement | null): void {
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
  }

  /** The keyboard came to an entry: it is the list's one stop for Tab from now on. */
  private onToldFocus(event: FocusEvent): void {
    const el = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('.told-entry') : null;
    if (!el?.dataset['told']) return;
    this.toldAt = el.dataset['told'];
    for (const other of this.toldEntries.values()) other.tabIndex = other === el ? 0 : -1;
  }

  /** ↑ ↓ to the entry before or after, Home and End to the newest and the oldest (Enter and Space press it, as a button). */
  private onToldKey(event: KeyboardEvent): void {
    const entries = [...this.toldList.children] as HTMLElement[];
    const at = entries.indexOf(document.activeElement as HTMLElement);
    if (at === -1) return;
    const to = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    // Up from the newest: back to the bell that opened the list.
    if (to < 0) this.waitsToldBtn.focus({ preventScroll: true });
    else this.focusTold(entries[Math.min(to, entries.length - 1)] ?? null);
  }

  /**
   * A kept task that has become a task (picked up by auto, or started by hand): its row's figure colours in over 320 ms
   * (opacity and filter only, inside the row). Not for a change a key drove.
   */
  private notePickups(state: UiState): void {
    const now = new Map(state.drafts.map((draft) => [draft.id, draft]));
    for (const [id, gone] of this.lastDrafts) {
      if (now.has(id)) continue;
      const task = state.tasks.find((one) => one.root === gone.folder && one.prompt === gone.prompt && Date.now() - one.createdAt < 10_000);
      if (task && !keyboardDriven()) this.picked.set(task.id, performance.now());
    }
    this.lastDrafts = now;
  }

  private renderDownloads(state: UiState): void {
    const active = state.downloads.filter((d) => d.state === 'progressing').length;
    clear(this.downloadsBtn);
    this.downloadsBtn.appendChild(icon('download'));
    if (active > 0) this.downloadsBtn.appendChild(h('span', { class: 'badge count-n', attrs: { 'aria-hidden': 'true' } }, countWords(active)));
    this.downloadsBtn.classList.toggle('on', state.downloadsOpen);
    this.downloadsEl.hidden = !state.downloadsOpen;
    this.downloadsCountdown(state);
    if (!state.downloadsOpen) return;
    const recent = [...state.downloads].sort((a, b) => b.startedAt - a.startedAt).slice(0, 8);
    // The sidebar is drawn at every change of the store (a link under the pointer is one): rows built anew each time
    // would take the keyboard off a focused Show and the press off a Cancel.
    const sig = JSON.stringify(recent.map((d) => [d.id, d.filename, d.state, d.receivedBytes, d.totalBytes]));
    if (sig === this.downloadsSig) return;
    this.downloadsSig = sig;
    clear(this.downloadsEl);
    if (recent.length === 0) this.downloadsEl.appendChild(h('div', { class: 'download' }, h('span', { class: 'meta' }, 'No downloads yet')));
    for (const download of recent) this.downloadsEl.appendChild(this.downloadRow(download));
  }

  /**
   * A list of downloads that a download opened puts itself away about five seconds after the last one in it has ended
   * (completed, failed or cancelled), as Chrome's and Safari's do. Not while the pointer or the keyboard is in it: then
   * a moment after they leave. A new download stops the countdown; a list the user opened is never counted down. The
   * list has no motion of its own to open with, and none to go with.
   */
  private downloadsCountdown(state: UiState): void {
    const due = state.downloadsOpen && state.downloadsAuto && !state.downloads.some((d) => d.state === 'progressing');
    if (!due) {
      if (this.downloadsTimer !== null) window.clearTimeout(this.downloadsTimer);
      this.downloadsTimer = null;
      this.downloadsHeld = false;
      return;
    }
    if (this.downloadsTimer === null && !this.downloadsHeld) this.downloadsTimer = window.setTimeout(() => this.downloadsDue(), DOWNLOADS_LINGER_MS);
  }

  private downloadsDue(): void {
    this.downloadsTimer = null;
    const state = this.store.state;
    if (!state.downloadsOpen || !state.downloadsAuto || state.downloads.some((d) => d.state === 'progressing')) return;
    if (this.downloadsPointer || this.downloadsEl.contains(document.activeElement)) {
      this.downloadsHeld = true;
      return;
    }
    this.store.update({ downloadsOpen: false, downloadsAuto: false });
  }

  /** The pointer or the keyboard left the list: if the countdown ended while they were in it, it goes a moment later. */
  private downloadsLeft(): void {
    if (!this.downloadsHeld) return;
    this.downloadsHeld = false;
    if (this.downloadsTimer === null) this.downloadsTimer = window.setTimeout(() => this.downloadsDue(), DOWNLOADS_AFTER_LEAVE_MS);
  }

  private downloadRow(download: DownloadInfo): HTMLElement {
    const percent = download.totalBytes > 0 ? Math.min(100, Math.round((download.receivedBytes / download.totalBytes) * 100)) : 0;
    const meta =
      download.state === 'progressing'
        ? `${formatBytes(download.receivedBytes)}${download.totalBytes ? ` of ${formatBytes(download.totalBytes)}` : ''}`
        : download.state === 'completed'
          ? formatBytes(download.receivedBytes)
          : download.state;
    // A row of 3 px cells, lit as far as it has come (the stylesheet counts the cells).
    const bar = h('i');
    bar.style.setProperty('--done', String((download.state === 'completed' ? 100 : percent) / 100));
    return h(
      'div',
      { class: 'download' },
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'name', title: download.url }, download.filename),
        download.state === 'progressing'
          ? h('button', { class: 'btn sm ghost', on: { click: () => void api.invoke('download:cancel', { id: download.id }).catch(this.actions.report) } }, 'Cancel')
          : download.state === 'completed'
            ? h('button', { class: 'btn sm ghost', on: { click: () => void api.invoke('download:show', { id: download.id }).catch(this.actions.report) } }, 'Show')
            : null,
      ),
      h('div', { class: 'meta' }, meta),
      download.state === 'progressing' ? h('div', { class: 'bar', attrs: { role: 'progressbar', 'aria-label': `Downloading ${download.filename}`, 'aria-valuemin': '0', 'aria-valuemax': '100', ...(download.totalBytes > 0 ? { 'aria-valuenow': String(percent) } : {}) } }, bar) : null,
    );
  }

  // ----- width -----------------------------------------------------------------------

  private installResize(handle: HTMLElement): void {
    handle.addEventListener('mousedown', (down) => {
      down.preventDefault();
      handle.classList.add('active');
      const startX = down.clientX;
      const startWidth = this.el.getBoundingClientRect().width;
      // The right sidebar grows as its handle goes left.
      const sign = this.side === 'right' ? -1 : 1;
      const move = (event: MouseEvent) => {
        const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + sign * (event.clientX - startX)));
        document.documentElement.style.setProperty(this.widthVar, `${width}px`);
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        handle.classList.remove('active');
        // Main keeps it: the chrome page's own storage is gone at quit.
        const width = Math.round(parseFloat(document.documentElement.style.getPropertyValue(this.widthVar)));
        if (Number.isFinite(width)) void api.invoke('shell:set', this.side === 'right' ? { projectsWidth: width } : { sidebarWidth: width }).catch(() => undefined);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  /** The custom property that is this sidebar's width (`.app`'s columns): the left's, or the right's. */
  private get widthVar(): string {
    return this.side === 'right' ? '--sidebar-r-w' : '--sidebar-w';
  }

  private restoreWidth(): void {
    const saved = this.side === 'right' ? api.boot?.shell?.projectsWidth : api.boot?.shell?.sidebarWidth;
    if (saved && saved !== SIDEBAR_DEFAULT) document.documentElement.style.setProperty(this.widthVar, `${Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, saved))}px`);
  }
}

