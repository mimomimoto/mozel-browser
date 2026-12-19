// Sidebar: title bar, spaces, favorites, the list in its sections, dock, downloads. Lists are rebuilt from the store
// on every render with FLIP animations. A page's address, site button and chips are on its pane's bar
// (components/stage.ts). This class puts the sidebar together and keeps what its parts share; each part draws one
// part of it or owns one behaviour (sidebar-*.ts): the strip, the favorites, the bookmarks, the browsing and the
// projects' lists, their rows and blocks, drops, the keyboard cursor, the search, find, the downloads.

import type { BotTarget } from './orca-bots.ts';
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, type AgentPreset, type SectionName } from '../../shared/ipc.ts';
import type { AgentHostId } from '../../shared/agent-hosts.ts';
import { NowPlayingStrip } from './now-playing.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { enter, placeIndicator } from '../lib/motion.ts';
import { openFolderColour, openProjectIcon } from './project-icon.ts';
import type { Store, UiState } from '../store.ts';
import { waitedWords, type TaskDraft } from '../../shared/tasks.ts';
import type { TrayKeep } from '../../shared/trays.ts';
import { NO_FILTER, type TabFilter } from '../../shared/tab-filter.ts';
import { projectGlyph } from '../lib/kind-icon.ts';
import { keyboardDriven } from '../lib/input.ts';
import { IS_MAC } from '../lib/platform.ts';
import { ScrollKeeper, type KeptPlace } from '../lib/scroll-keep.ts';
import { sameData } from '../../shared/same-data.ts';
import { BlockRows } from './sidebar-blocks.ts';
import { BookmarkSection } from './sidebar-bookmarks.ts';
import { BrowsingList } from './sidebar-browsing.ts';
import { DownloadsList } from './sidebar-downloads.ts';
import { FavoriteGrid } from './sidebar-favorites.ts';
import { HandOrder } from './sidebar-hand-order.ts';
import { ItemRows } from './sidebar-rows.ts';
import { ListCursor } from './sidebar-cursor.ts';
import { ListDrops } from './sidebar-drops.ts';
import { PinboardRows } from './sidebar-pinboard.ts';
import { ProjectList } from './sidebar-projects.ts';
import { RowPreview } from './sidebar-preview.ts';
import { SectionRules } from './sidebar-rules.ts';
import { SidebarFind } from './sidebar-find.ts';
import { SpaceStrip } from './sidebar-spaces.ts';
import { TabSearch } from './sidebar-search.ts';
import { FOLLOW_MS } from './sidebar-common.ts';

export interface SidebarActions {
  /** What needs the user changed: how many (the Dock badge), and which conversations wait (the spaces' marks). */
  waiting?: (count: number, conversations: ReadonlySet<string>) => void;
  /** The conversations that need the user now; null before the right sidebar has drawn. */
  waitingConversations?: () => ReadonlySet<string> | null;
  /** One of Orca's bots or groups pressed under Orca's rule: its page over the stage, or a new one's sheet. */
  openBot: (target: BotTarget) => void;
  /** Opens one of Orca's bots' Home Chat on the stage. */
  openBotChat: (botId: string) => void;
  /** Opens the new-task card filled from a saved draft. */
  openDraft: (draft: TaskDraft) => void;
  /** Keeps the sidebar shown for `reason` (it may be folded, or only peeking) until `release`. */
  hold: (reason: string) => void;
  release: (reason: string) => void;
  openUrl: (input: string, itemId: string | undefined) => void;
  activateItem: (itemId: string) => void;
  /** Opens a task's review: what it changed, its commits and pull request. */
  review: (taskId: string) => void;
  closeItem: (itemId: string) => void;
  /** Undo from the toast for a conversation that was just settled. */
  undoSettle: (threadId: string) => void;
  /** Toast for tabs the filter closed together, with an Undo. */
  closedTogether: (count: number) => void;
  /** Toast for the ordinary pages the broom closed, with an Undo that restores them in place. */
  closedPages: (closeId: string, count: number) => void;
  bringPagesBack: (closeId: string) => void;
  undoClose: (count: number) => void;
  moveItem: (itemId: string, toIndex: number) => void;
  moveItemToSpace: (itemId: string, spaceId: string) => void;
  newTab: () => void;
  newTerminal: () => void;
  newBoard: () => void;
  /** The new-task card, for `folder`'s project when given; `hostId`: started from that host's section. */
  newTask: (folder?: string, hostId?: AgentHostId) => void;
  togglePanel: (panel: 'agents' | 'history' | 'settings' | 'bookmarks' | 'tasks') => void;
  toggleSidebar: () => void;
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
  /** Show `itemId` and `otherId` side by side (the first on the left, in its pane). */
  splitWith: (itemId: string, otherId: string) => void;
  swapPanes: (pane: number, withPane: number) => void;
  insertPane: (pane: number, itemId: string, zone: 'left' | 'right' | 'top' | 'bottom' | 'auto') => void;
  assignPane: (pane: number, itemId: string) => void;
  toggleFocus: () => void;
  terminalFind: (itemId: string, text: string, forward: boolean, next: boolean) => { matches: number; index: number };
  terminalFindClear: (itemId: string) => void;
  /** Adds the Chrome Web Store extension whose page is in front, after the user confirms. */
  addFromStore: (id: string, itemId: string) => Promise<void>;
  report: (err: unknown) => void;
}

const MIN_WIDTH = SIDEBAR_MIN;
const MAX_WIDTH = SIDEBAR_MAX;

/** Parts of the list that decide themselves what a drop on them means (not the open room at the end). */
const OWN_DROPS = '.item, .group, .panes-row, .bookmarks-section, .side-rule';

/**
 * The dragged entry, shared by the two sidebars: a tab dragged from the left lands in a project's folder on the right,
 * a project's page dragged from the right lands among the browsing tabs. A tab, a split or a folder.
 */
const carried: { item: string | null; split: string | null; group: string | null } = { item: null, split: null, group: null };

/** The left sidebar is a space's (browsing), the right one the window's (projects). */
export type SidebarSide = 'left' | 'right';

export class Sidebar {
  readonly el: HTMLElement;
  readonly store: Store;
  readonly actions: SidebarActions;
  readonly side: SidebarSide;
  /**
   * Its parts, each drawing one part of the sidebar or owning one behaviour (sidebar-*.ts). What they share is kept
   * here: the list and its mark, the filter, the keyboard cursor, what is being dragged, the rename being typed.
   */
  readonly finder: SidebarFind;
  readonly favorites: FavoriteGrid;
  readonly bookmarks: BookmarkSection;
  readonly rules: SectionRules;
  readonly browsing: BrowsingList;
  readonly search: TabSearch;
  readonly projects: ProjectList;
  readonly handOrder: HandOrder;
  readonly pinboard: PinboardRows;
  readonly rows: ItemRows;
  readonly blocks: BlockRows;
  readonly drops: ListDrops;
  readonly cursor: ListCursor;
  readonly preview: RowPreview;
  readonly spaces: SpaceStrip;
  readonly downloads: DownloadsList;
  /**
   * The list's sections (projects, then bookmarks, then everything else). Each named section begins with a thin rule
   * with its sign; an empty section has no rule. The rules and the two kept parts (bookmarks, pinned rows) are never
   * removed from the list; the rows between them are redrawn.
   */
  projRule: HTMLElement;
  listEl: HTMLElement;
  indicator: HTMLElement;
  /** The row the indicator was last put on (the tab in front, or its folder), and the list's width then. */
  indicatorAt: HTMLElement | null = null;
  private listWidth = -1;
  /** Under the open space's row: its pinned items, its list, the New Tab row. Never removed from the page, so its scroll position stays. */
  openEl: HTMLElement;
  private statusEl: HTMLElement;
  /** The now-playing strip at the foot of the left sidebar (components/now-playing.ts); none on the right. */
  private nowPlaying: NowPlayingStrip | null;
  private toastEl: HTMLElement;
  /** The toast's text and actions, redrawn only when they change: a button redrawn under a press loses the click. */
  private toastSaid = '';
  /** True while a render draws a different space than the last one. */
  switched = false;
  lastSpaceId: string | null = null;
  /** The item in front at the last redraw: when it changes, the cursor and the list follow it. */
  lastActiveId: string | null = null;
  /** What the last full render of the list was made from (everything but the tab in front): `frontOnly`. */
  private drawnFrom: { refs: unknown[]; snap: UiState['snapshot']; times: Readonly<Record<string, number>> } | null = null;
  /**
   * A press is under way on something pressable here, and state that arrived meanwhile is drawn after its click. Rows
   * are recreated on every tab change, and a press whose row was replaced between down and up never becomes a click
   * (a press lasts 100 to 200 ms; a page that keeps changing its title can redraw the list more often).
   */
  private pressing = false;
  private heldState: UiState | null = null;
  private pressCap = 0;
  /** The lists are being drawn again: a field that loses the keyboard now was taken out, not left. */
  private redrawing = false;
  private renameDraft: { key: string; value: string } | null = null;
  /** The tab list's filter (the search row, or `/`): words, kinds and traits; none means everything. */
  filter: TabFilter = NO_FILTER;
  /**
   * The times an order by time reads (when each tab was last in front). Frozen while the pointer is over the list so a
   * row does not move from under it; updated when the pointer leaves.
   */
  times: Record<string, number> = {};
  overList = false;
  /** The keyboard cursor on a sidebar row: an item id, `group:<id>` or `split:<id>`. */
  kbdKey: string | null = null;
  /**
   * The cursor is drawn only while the keyboard is in the list and has moved it. A row chosen with the pointer is where
   * the arrows start from, not something to mark: a ring there would stay when another tab comes to the front.
   */
  cursorLive = false;
  /** A click on a folder's name waits here, to be told apart from a double-click (a rename). */
  groupClickTimer = 0;
  /** The conversations the right sidebar lists as rows of their own: the strip and the picker name only these. */
  listed: ReadonlySet<string> | null = null;
  /**
   * The conversations with a row in the right sidebar: those listed, plus a helper under its lead while it has its own
   * row (it asks). The hosts' waiting counts and the count of what needs the user are among these.
   */
  shown: ReadonlySet<string> | null = null;
  /** The tab being dragged; shared by both sidebars (`carried`). */
  get dragging(): string | null {
    return carried.item;
  }
  set dragging(id: string | null) {
    carried.item = id;
  }
  /** A split header being dragged (the whole block moves); shared by both sidebars (`carried`). */
  get draggingSplit(): string | null {
    return carried.split;
  }
  set draggingSplit(id: string | null) {
    carried.split = id;
  }
  /** A folder header being dragged (the folder and its contents move); shared by both sidebars. */
  get draggingGroup(): string | null {
    return carried.group;
  }
  set draggingGroup(id: string | null) {
    carried.group = id;
  }
  draggingFavorite: string | null = null;
  draggingBookmark: string | null = null;
  draggingFolder: string | null = null;
  draggingSpace: string | null = null;

  constructor(store: Store, actions: SidebarActions, side: SidebarSide = 'left') {
    this.store = store;
    this.actions = actions;
    this.side = side;
    // The parts. The rules come first (the other parts make their rules with them), then the parts with no element of
    // their own. Each of the others makes its elements and their listeners as it is made: the search before the
    // browsing list (whose ordinary rule holds the search's tools), the strip after the open space's part (its page
    // holds the favorites and `openEl`).
    this.rules = new SectionRules(this);
    this.drops = new ListDrops(this);
    this.handOrder = new HandOrder(this);
    this.cursor = new ListCursor(this);
    this.preview = new RowPreview(this);
    this.rows = new ItemRows(this);
    this.blocks = new BlockRows(this);
    this.projects = new ProjectList(this);
    this.pinboard = new PinboardRows(this);
    // Waiting times count up in place: no row is redrawn for them.
    window.setInterval(() => {
      for (const time of this.el.querySelectorAll<HTMLElement>('.item-line-time[data-since]')) time.textContent = waitedWords(Date.now() - Number(time.dataset['since']));
    }, 30_000);
    this.finder = new SidebarFind(this);
    // No part of the sidebar has a text label: parts are told apart by shape, and their names are kept for assistive
    // technology and tooltips.
    this.favorites = new FavoriteGrid(this);
    this.search = new TabSearch(this);
    this.browsing = new BrowsingList(this);
    this.projRule = this.rules.makeRule('projects', 'proj-rule', projectGlyph(12));
    this.indicator = h('div', { class: 'indicator' });
    this.bookmarks = new BookmarkSection(this);
    // Top to bottom: projects, bookmarks, pinned rows, everything else (`renderItems` puts the projects' rows after their
    // rule and the rest at the end). The right sidebar's list holds the hosts' rules and the cube's (placed by
    // `renderProjects`); the bookmarks, the pins and the ordinary section are the left's.
    this.listEl = side === 'right' ? h('div', { class: 'list' }, this.indicator, this.pinboard.pbPinRule, this.pinboard.pbPins, this.projRule, this.projects.archGap, this.projects.archRule) : h('div', { class: 'list' }, this.indicator, this.projRule, this.browsing.trayRule, this.bookmarks.bookmarksEl, this.browsing.pinRule, this.browsing.pinnedEl, this.browsing.restRule);
    this.nowPlaying = side === 'left' ? new NowPlayingStrip({ report: (err) => this.actions.report(err) }) : null;
    // Arrow keys walk the rows once a list has focus (click a row, or Down from the filter field). The list keeps the row
    // of the tab in front in view while it settles after a change, and stops as soon as the user scrolls.
    // When the list's width changes (sidebar resized or restored), the indicator of the tab in front takes the rows' new
    // width in the same frame, without animating.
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
    // The pinned rows are inside the list: one element takes focus for all of it.
    this.listEl.tabIndex = -1;
    this.listEl.addEventListener('keydown', (event) => this.cursor.onListKey(event));
    // Focus left the list: hide its cursor.
    this.listEl.addEventListener('focusout', () => {
      this.cursorLive = false;
      this.cursor.applyCursor();
    });
    const dropAtEnd = (event: DragEvent): void => {
      this.openEl.classList.remove('drop-end');
      // The bookmarks' part of the list extends to the next rule, including the room under their last row: a tab dropped
      // there becomes a bookmark, not the last tab.
      const spot = this.bookmarks.bookmarkSpot(event);
      if (spot) {
        event.preventDefault();
        this.bookmarks.dropInBookmarks(spot, event.altKey);
        return;
      }
      // A row, a block, a split's row, the bookmarks and the rules handle drops themselves (or refuse them).
      if ((event.target as HTMLElement).closest(OWN_DROPS)) return;
      this.drops.landAtEnd(event);
    };

    // The + under the list opens the menu of new things, like a right-click on the sidebar (New Folder is in it).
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
    // An order by time holds still under the pointer (`times`): pressing a row brings it to the front, which would move
    // it. When the pointer leaves, the list reorders. Not during a drag: Chromium cancels pointer events when a drag
    // starts, and rows redrawn then lose the drag.
    this.listEl.addEventListener('pointerenter', () => (this.overList = true));
    this.listEl.addEventListener('pointerleave', () => {
      this.overList = false;
      const order = this.store.activeSpace()?.order;
      if ((order !== 'newest' && order !== 'oldest') || this.drops.carries()) return;
      const live = this.store.state.snapshot?.lastActive ?? {};
      if (Object.entries(live).some(([id, at]) => this.times[id] !== at)) this.render(this.store.state);
    });
    this.openEl = h('div', { class: 'space-open' }, this.search.lensRow, this.search.filterEl, this.listEl, newRow);
    // The tabs' part of the sidebar accepts a drop anywhere: on a row the row decides where, and in the empty room under
    // the last row, down to the footer, it means "at the end" (a line under the last row shows it). The list itself is
    // only as tall as its rows.
    this.openEl.addEventListener('dragover', (event) => {
      if (this.drops.carries()) event.preventDefault();
    });
    // The step in which the pointer enters another element gets only `dragenter` (Chromium sends no dragover with it),
    // and a drop released then is refused unless that event was accepted too. Rows are redrawn at every change (several
    // times a second while a page loads), so the pointer is often on a new row.
    this.openEl.addEventListener('dragenter', (event) => {
      if (this.drops.carries()) event.preventDefault();
    });
    // The line is cleared in the capture phase, so a row that stops the event still clears it.
    this.openEl.addEventListener(
      'dragover',
      (event) => {
        const over = event.target as HTMLElement;
        // Among the bookmarks, their single mark shows where the drop lands (any tab mark the pointer passed is cleared).
        const spot = this.bookmarks.bookmarkSpot(event);
        this.bookmarks.markBookmarkSpot(spot);
        if (spot) this.drops.clearDropMarkers();
        // Not over a row or a block (they mark the spot themselves), and not where a tab or a split would be pinned.
        const pins = Boolean(over.closest('.list.pinned')) && (this.dragging !== null || this.draggingSplit !== null);
        this.openEl.classList.toggle('drop-end', this.drops.carries() && !spot && !over.closest(OWN_DROPS) && !pins);
      },
      true,
    );
    this.openEl.addEventListener('dragleave', (event) => {
      if (event.relatedTarget instanceof Node && this.openEl.contains(event.relatedTarget)) return;
      this.openEl.classList.remove('drop-end');
      this.bookmarks.markBookmarkSpot(null);
    });
    this.openEl.addEventListener('drop', dropAtEnd);
    this.spaces = new SpaceStrip(this);
    this.statusEl = h('div', { class: 'status-url' });
    this.downloads = new DownloadsList(this);
    void this.rows.loadPresets();
    this.toastEl = h('div', { class: 'toast', hidden: true, attrs: { role: 'status', 'aria-live': 'polite' } });

    const resizer = h('div', { class: `sidebar-resizer${side === 'right' ? ' at-left' : ''}`, title: 'Drag to resize' });
    this.installResize(resizer);

    if (side === 'right') {
      // The right sidebar: its fold button at its inner edge, mirroring the left's; the projects' list; under it a + for a
      // new task where the left's + makes new tabs. It is resized at its left edge.
      const plusRight: HTMLButtonElement = h(
        'button',
        { class: 'newtab', type: 'button', title: 'New task: an agent at work on one of your projects, or a quick chat', attrs: { 'aria-label': 'New task' }, on: { click: () => this.actions.newTask() } },
        icon('plus'),
      );
      this.el = h(
        'aside',
        { class: 'sidebar sidebar-right', attrs: { 'aria-label': 'Projects' } },
        // The fold button in the top row; the list starts right under that row.
        h('div', { class: 'titlebar' }, h('button', { class: 'iconbtn', title: 'Fold the projects away', on: { click: () => this.actions.toggleProjects() } }, icon('sidebar'))),
        // An empty list's text goes under the search, where the eye is.
        h('div', { class: 'projects', id: 'right-projects' }, this.projects.prSearchRow, this.projects.emptyNote, this.listEl, h('div', { class: 'newrow' }, plusRight)),
        resizer,
      );
    } else this.el = h(
      'aside',
      { class: 'sidebar' },
      h('div', { class: 'titlebar' }, h('button', { class: 'iconbtn', title: 'Fold the sidebar away', on: { click: () => this.actions.toggleSidebar() } }, icon('sidebar'))),
      // Back, forward, reload, the address, its chips and the site information are on the page's own bar
      // (components/stage.ts). The find bar goes there too (`placeFind`); it is kept here while no page is shown.
      this.finder.findBar,
      this.spaces.fleetEl,
      // Favorites are launchers at the top. Under them the list: projects, bookmarks, then everything else.
      this.spaces.stageEl,
      h(
        'div',
        { class: 'footer' },
        this.statusEl,
        this.downloads.downloadsEl,
        this.nowPlaying?.el ?? null,
        h(
          'div',
          { class: 'dock' },
          // Left to right: Settings, the archive, Downloads. The archive is History: visited pages and, on its second page,
          // archived tabs and quick chats. Terminals and boards are made from the + and a right-click. The now-playing strip
          // sits right above (components/now-playing.ts).
          h('button', { class: 'iconbtn', title: 'Settings', on: { click: () => this.actions.togglePanel('settings') } }, icon('settings')),
          h('button', { class: 'iconbtn archive-btn', title: 'History', on: { click: () => this.actions.togglePanel('history') } }, icon('history')),
          this.downloads.downloadsBtn,
          h('span', { class: 'spacer' }),
        ),
      ),
      this.toastEl,
      resizer,
    );
    this.restoreWidth();
    this.holdPresses();
    if (side === 'right') this.pinboard.installPinboardDrops();
    // While a tab, split, folder or favorite is dragged, a space without bookmarks shows where the first one goes (the
    // bookmarks' rule and an empty place). Set by a class a frame after the drag starts, so nothing is redrawn under the
    // drag (a row redrawn while a drag starts loses it).
    this.el.addEventListener('dragstart', () => requestAnimationFrame(() => this.el.classList.toggle('carrying', this.drops.carriesPage())));
    for (const name of ['dragend', 'drop'] as const) document.addEventListener(name, () => this.el.classList.remove('carrying'), true);
    // Every drag starts with no manually ordered row carried: one whose dragend was lost (row redrawn) is forgotten.
    document.addEventListener('dragstart', () => (this.handOrder.orderDrag = null), true);
    // Left sidebar only: a right-click that is not on a row, a tile or a field opens the menu of new things; on a rule,
    // its section's own items come first. Rows, tiles, discs and folder heads have their own menus (they handle the
    // event first), fields their text menu.
    if (side === 'left') this.el.addEventListener('contextmenu', (event) => {
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || target.closest('input, textarea, [contenteditable="true"], .footer, .fleet, .favorites')) return;
      event.preventDefault();
      const section = (target.closest<HTMLElement>('.side-rule')?.dataset['section'] ?? null) as SectionName | null;
      this.openNewMenu(event.clientX, event.clientY, section);
    });
    // A two-finger horizontal swipe goes to the neighbouring space (left sidebar only).
    if (side === 'left') this.el.addEventListener('wheel', (event) => this.spaces.onWheel(event), { passive: true });
    // See `render`: content redrawn under a resting pointer gets its hover style at once.
    this.el.addEventListener(
      'pointermove',
      (event) => {
        this.el.classList.remove('still');
        // What held while the pointer rested where it pressed (`favPressed`, `closedAtBookmark`) ends when it moves away.
        const left = (place: DOMRect): boolean => event.clientX < place.left || event.clientX > place.right || event.clientY < place.top || event.clientY > place.bottom;
        if (this.favorites.favPressed && left(this.favorites.favPressed.place)) {
          this.favorites.favPressed = null;
          for (const tile of this.favorites.favoritesEl.querySelectorAll('.fav.pressed')) tile.classList.remove('pressed');
        }
        if (this.bookmarks.closedAtBookmark && left(this.bookmarks.closedAtBookmark.place)) this.bookmarks.closedAtBookmark = null;
      },
      { passive: true },
    );
  }

  /**
   * A press on something pressable defers redraws until it is released (see `pressing`): the button came up (its click
   * has run by the next task), a drag began (the drag's handlers take over), the window lost the pointer, or two seconds
   * passed (that is no click). What arrived meanwhile is drawn then.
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
    // The window's own blur only: an element's blur (focus leaving a row on press) is not a release.
    window.addEventListener('blur', (event) => {
      if (event.target === window) release();
    });
  }

  // ----- public ---------------------------------------------------------------------

  render(state: UiState): void {
    // A press is down on a part of the list: changes are drawn once it is released (`holdPresses`).
    if (this.pressing) {
      this.heldState = state;
      return;
    }
    const active = this.store.activeItem();
    if (!this.finder.findBar.hidden && active?.id !== this.finder.findItemId) this.finder.hideFind();
    // A different space than the last render: its page appears at once, or slides in when the pointer asked for it.
    const snap = state.snapshot;
    // A loading tab shows a moving grain under its icon, unless more than three load at once (a restore, Open All): then
    // the icons are only dimmed, so the list does not flicker all over.
    const loadingTabs = snap ? Object.values(snap.items).filter((one) => one.kind === 'web' && one.loading).length : 0;
    this.el.classList.toggle('many-loading', loadingTabs > 3);
    this.switched = this.side === 'left' && snap !== null && this.lastSpaceId !== null && snap.activeSpaceId !== this.lastSpaceId;
    const incoming = this.switched && snap && this.lastSpaceId ? this.spaces.slideFor(snap.spaces, this.lastSpaceId, snap.activeSpaceId) : 0;
    // A slide still in progress stops where it is: what it brought in is no longer the open space.
    if (this.switched) this.spaces.stopSlide();
    if (incoming !== 0) this.spaces.leaveGhost();
    // A name being typed (a tab's, a folder's, a split's, a bookmark's) is redrawn with its rows. Removing its field makes
    // it lose focus, which is not the user leaving it: the rename continues in the new field with the typed text and
    // caret (the list is redrawn whenever a page loads or a session speaks).
    const typed = document.activeElement;
    const caret = typed instanceof HTMLInputElement && typed.classList.contains('rename') && this.el.contains(typed) ? { start: typed.selectionStart, end: typed.selectionEnd } : null;
    // Focus on a folder's head (a project's name, a folder's chevron) stays there when the head is redrawn: the key that
    // folded it redrew it, and the next key would otherwise go nowhere.
    const onHead = typed instanceof HTMLElement && this.listEl.contains(typed) && typed.matches('.tab-group-head > .name, .tab-group-head > .lead') ? { group: typed.closest<HTMLElement>('.tab-group')?.dataset['group'] ?? '', part: typed.classList.contains('name') ? '.name' : '.lead' } : null;
    // Focus on a part inside the list (a tab's ×, a row's chip, a folder's head) is parked on the list itself while rows
    // are redrawn. Chromium scrolls a scroller back to its top when the focused element is removed with the rows around
    // it, so closing a tab with its × (the button keeps focus) jumped the list to the top. A part that is redrawn (a rule's
    // sign) gets focus back after the redraw. Not a name being typed: its field continues in the new one (above).
    const parked = !caret && typed instanceof HTMLElement && typed !== this.listEl && this.listEl.contains(typed) ? typed : null;
    // The lists are recreated at every tab change. A row or tile created under a resting pointer would fade into its hover
    // style each time (a blink at every redraw, four times a second beside a page that keeps changing). Until the
    // pointer moves, new content takes that style at once (styles: `.sidebar.still`).
    this.el.classList.add('still');
    this.redrawing = true;
    try {
      const quick = !this.switched && !caret && !onHead && this.frontOnly(state);
      if (parked && !quick) this.listEl.focus({ preventScroll: true });
      if (this.side === 'right') {
        if (!quick) this.projects.renderProjects(state);
      } else {
        this.favorites.renderFavorites(state);
        if (!quick) this.browsing.renderItems(state);
        this.spaces.renderSpaces(state);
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
    if (incoming !== 0) this.spaces.slideIn(incoming);
    this.downloads.renderDownloads(state);
    this.statusEl.textContent = state.hoverUrl;
    this.statusEl.title = state.hoverUrl;
    this.statusEl.classList.toggle('on', state.hoverUrl !== '');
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
            ? [h('button', { class: 'toast-undo', type: 'button', on: { click: () => ('threadId' in undo ? this.actions.undoSettle(undo.threadId) : 'pages' in undo ? this.actions.bringPagesBack(undo.pages) : 'unarchive' in undo ? this.projects.unarchiveFromToast(undo.unarchive, undo.hostId, undo.all) : 'unarchiveMany' in undo ? undo.unarchiveMany.forEach((root) => this.projects.unarchiveFromToast(root, null, false)) : this.actions.undoClose(undo.reopen)) } }, 'Undo')]
            : []),
      );
      if (state.toast) enter(this.toastEl, 0, 8);
    }
    this.lastSpaceId = state.snapshot?.activeSpaceId ?? null;
  }

  /** What stays in the list between renders: the indicator, the rules, the bookmarks and the pinned rows. */
  keptInList(): HTMLElement[] {
    return [this.indicator, this.pinboard.pbPinRule, this.pinboard.pbPins, ...this.rules.hostRules.values(), ...this.rules.kindRules.values(), ...this.rules.leftHostRules.values(), this.projRule, this.projects.archGap, this.projects.archRule, this.browsing.trayRule, this.bookmarks.bookmarksEl, this.browsing.pinRule, this.browsing.pinnedEl, this.browsing.restRule];
  }

  wasLaidOut = false;
  /** Saves the left list's scroll position as it scrolls (lib/scroll-keep.ts); null on the right. */
  listKeeper: ScrollKeeper | null = null;
  /** Each space's saved list position, by space. */
  readonly spacePlaces = new Map<string, { place: KeptPlace | null; front: string | null }>();
  /** Until this time the list keeps the row of the tab in front in view (0: the user scrolls freely). */
  followUntil = 0;

  /**
   * The sidebar was just laid out again (shown by a key or a press): put the indicator on the front tab's row in this
   * frame, before anything reads or paints it. While the list was hidden the indicator could not be measured; a glide
   * shows the list some frames after the store changed, and the first of them would still have it at its old place.
   */
  placeMark(): void {
    if (this.indicatorAt?.isConnected) placeIndicator(this.indicator, this.indicatorAt, true);
  }

  followActive(): void {
    if (performance.now() > this.followUntil || this.listEl.getClientRects().length === 0) return;
    const row = this.listEl.querySelector<HTMLElement>('.item.active, .pane-cell.active, .bmk.active');
    if (row) this.bringIntoSight(row);
  }

  /**
   * Scrolls only the open list so that `row` is in view. Not `scrollIntoView`: that also scrolls every clipped ancestor,
   * including the stage the spaces slide in. The row's position comes from the layout, not from where it is painted, so
   * a row still animating to its place (a tab opened above it) is measured where it will end up.
   */
  private bringIntoSight(row: HTMLElement): void {
    const list = this.listEl;
    let top = 0;
    for (let el: HTMLElement | null = row; el && el !== list; el = el.offsetParent instanceof HTMLElement ? el.offsetParent : null) top += el.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 4);
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
  }

  /**
   * True when only the front tab changed since the last render and both rows are visible plain rows: the marks move
   * (class, indicator, cursor) and nothing is rebuilt (with hundreds of tabs, rebuilding every row of both sidebars on
   * each tab switch is slow). Any other change, or a row in a split, a folded section, a nest or outside the list,
   * redraws the whole list.
   */
  private frontOnly(state: UiState): boolean {
    const snap = state.snapshot;
    const keys = (Object.keys(state) as Array<keyof UiState>).filter((key) => key !== 'snapshot' && key !== 'hoverUrl');
    const refs = keys.map((key) => state[key]);
    // Every switch stamps the tab's time (`lastActive`). The list reads the times only to order by them while the pointer
    // is away from it, and to put a tray's tabs under their day: a stamp that does neither is not a change of the list
    // (it used to make every switch redraw both sidebars in full).
    const order = snap ? snap.spaces.find((one) => one.id === snap.activeSpaceId)?.order : undefined;
    const timesOrder = (order === 'newest' || order === 'oldest') && !this.overList;
    const times = snap?.lastActive ?? {};
    const before = this.drawnFrom;
    this.drawnFrom = { refs, snap, times };
    if (!before || !snap || before.refs.length !== refs.length || refs.some((ref, i) => ref !== before.refs[i])) return false;
    if (!sameData(before.snap, snap, (key) => key === 'activeItemId' || (key === 'lastActive' && !timesOrder))) return false;
    const day = (at: number | undefined): string => (at === undefined ? '' : new Date(at).toDateString());
    if (Object.entries(times).some(([id, at]) => before.times[id] !== at && day(before.times[id]) !== day(at))) return false;
    const space = snap.spaces.find((one) => one.id === snap.activeSpaceId);
    const activeId = space?.activeItemId ?? null;
    if (activeId === this.lastActiveId) return false;
    const rowOf = (id: string | null): HTMLElement | null => (id ? this.listEl.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(id)}"], .item.obt-bot[data-tab="${CSS.escape(id)}"]`) : null);
    const plain = (row: HTMLElement | null): boolean => row !== null && row.closest('.panes-row') === null && row.getClientRects().length > 0;
    const now = rowOf(activeId);
    const was = rowOf(this.lastActiveId);
    // A row that is not in this list: on the right, a tab in no project (a page, a terminal) has none, which is fine;
    // anything else may be folded away or in a nest that opens for it.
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
    this.cursor.applyCursor();
    return true;
  }

  /** The tab menu's Labels...: the task's row shows its labels field. */
  startLabels(itemId: string): void {
    this.rows.editingLabels = itemId;
    this.render(this.store.state);
  }

  /** The sidebar's menu of new things (drawn by main): a right-click on the sidebar or a rule, or a press on the +. */
  private openNewMenu(x: number, y: number, section: SectionName | null): void {
    void api.invoke('sidebar:menu', { x, y, section }).catch(this.actions.report);
  }

  /** Native menus ask for an inline rename of a group, space, split, bookmark or bookmark folder. */
  startRenameFromMenu(kind: 'group' | 'space' | 'split' | 'bookmark' | 'bookmark-folder', id: string): void {
    if (kind === 'group') this.blocks.editingGroup = id;
    else if (kind === 'split') this.blocks.editingSplit = id;
    else if (kind === 'space') this.spaces.editingSpace = id;
    else if (kind === 'bookmark') {
      this.bookmarks.editingBookmark = id;
      this.rules.unfold('bookmarks');
    } else {
      this.bookmarks.editingFolder = id;
      this.rules.unfold('bookmarks');
    }
    this.render(this.store.state);
  }

  /** What the sidebar is dragging right now, for drop targets outside it (the Bookmarks panel). */
  dragState(): { itemId: string | null; splitId: string | null } {
    return { itemId: this.dragging, splitId: this.draggingSplit };
  }

  /** `allowEmpty`: an emptied field is an answer too (a tab's custom name removed), not a cancelled rename. */
  inlineRename(key: string, value: string, commit: (next: string) => void, done: () => void, className = 'label', commitUnchanged = false, allowEmpty = false): HTMLElement {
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
      // Swap the field back to text in place: a full re-render here would replace the element the user is clicking on (blur
      // fires on mousedown), and the click would be lost.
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
      // A field that replaced one removed by the redraw already has focus and its caret.
      if (!input.isConnected || document.activeElement === input) return;
      const hadDraft = this.renameDraft?.key === key;
      input.focus();
      if (!hadDraft) input.select();
    });
    return wrap;
  }

  // ----- a project's icon and a folder's colour -------------------------------------------------------------

  /**
   * A project's icon picker under its folder's head (above it when there is no room), from its menu's Change Icon....
   * The sidebar stays shown while it is open; focus goes into it and returns where it was.
   */
  showProjectIcon(groupId: string): void {
    this.spaces.hideSpaceIcon(false);
    this.spaces.hideSpaceColour();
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
    this.spaces.hideSpaceIcon(false);
    this.spaces.hideSpaceColour();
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

  // ----- width -----------------------------------------------------------------------

  private installResize(handle: HTMLElement): void {
    handle.addEventListener('mousedown', (down) => {
      down.preventDefault();
      handle.classList.add('active');
      const startX = down.clientX;
      const startWidth = this.el.getBoundingClientRect().width;
      // The right sidebar grows as its handle moves left.
      const sign = this.side === 'right' ? -1 : 1;
      const move = (event: MouseEvent) => {
        const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + sign * (event.clientX - startX)));
        document.documentElement.style.setProperty(this.widthVar, `${width}px`);
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        handle.classList.remove('active');
        // Main persists it: the chrome page's own storage is gone at quit.
        const width = Math.round(parseFloat(document.documentElement.style.getPropertyValue(this.widthVar)));
        if (Number.isFinite(width)) void api.invoke('shell:set', this.side === 'right' ? { projectsWidth: width } : { sidebarWidth: width }).catch(() => undefined);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  /** The custom property holding this sidebar's width (`.app`'s columns): the left's or the right's. */
  private get widthVar(): string {
    return this.side === 'right' ? '--sidebar-r-w' : '--sidebar-w';
  }

  private restoreWidth(): void {
    const saved = this.side === 'right' ? api.boot?.shell?.projectsWidth : api.boot?.shell?.sidebarWidth;
    if (saved && saved !== SIDEBAR_DEFAULT) document.documentElement.style.setProperty(this.widthVar, `${Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, saved))}px`);
  }

  // ----- what app.ts and a sheet ask of the parts (a sheet calls some by name: shared/sheet-mirror.ts) ----------

  showFind(text?: string): void {
    this.finder.showFind(text);
  }

  placeFind(host: HTMLElement | null): void {
    this.finder.placeFind(host);
  }

  findShown(): boolean {
    return this.finder.findShown();
  }

  watchFind(fn: (shown: boolean) => void): void {
    this.finder.watchFind(fn);
  }

  onFindResult(payload: { itemId: string; activeMatchOrdinal: number; matches: number }): void {
    this.finder.onFindResult(payload);
  }

  orderMove(token: string, by: -1 | 1, keys: boolean): void {
    this.handOrder.orderMove(token, by, keys);
  }

  showNewProject(hostId: AgentHostId | null, back: HTMLElement | null = null, made?: (made: { root: string; added: AgentHostId[] }) => void): void {
    this.projects.showNewProject(hostId, back, made);
  }

  newBookmarkFolder(): void {
    this.bookmarks.newBookmarkFolder();
  }

  openFilter(): void {
    this.search.openFilter();
  }

  setTrayKeep(kept: TrayKeep[]): void {
    this.browsing.setTrayKeep(kept);
  }

  setPresets(presets: AgentPreset[]): void {
    this.rows.setPresets(presets);
  }

  showSpaceIcon(spaceId: string, field: HTMLInputElement | null = null): void {
    this.spaces.showSpaceIcon(spaceId, field);
  }

  showSpaceColour(spaceId: string): void {
    this.spaces.showSpaceColour(spaceId);
  }

  hideSpaceColour(): void {
    this.spaces.hideSpaceColour();
  }

  waitsChanged(): void {
    this.spaces.waitsChanged();
  }

  cancelDrag(): void {
    this.drops.cancelDrag();
  }
}
